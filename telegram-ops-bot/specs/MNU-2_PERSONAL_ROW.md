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
[⭐ Sell Bundles / Than] [⭐ Transfer Stock]      ← new
[📋 More Options (1)]
```

Two placements were drawn:

- **A, on top** (what was first offered): every grid tile moves one row down when the row appears and
  back up when it goes.
- **B, under the grid, above More Options** (recommended after the review): no grid tile ever moves;
  only More Options sits one row lower. After More Options the full grid is drawn as today, without the
  row, so nothing shifts and no tile shows twice.

A button reads `⭐ <the tile's own name>` and opens the tile exactly as from its section.

## 3. The rules proposed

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
   recording off, or when the counts could not be read (the menu never waits for the database: counts
   are read once for everyone in the background and kept in memory; what is kept is the COUNTS, never
   the chosen row).
6. **Settings `MENU_PERSONAL_TILES`**: 2 = on (proposed default), 0 = off. Live within the settings cache.
7. **A starred tap ends a live flow** the way a section tap does (the tile is otherwise reached only
   through its section, which does), and is recorded as a tap on that tile.

## 4. What the build would touch

- New `src/services/menuFavourites.js` (the pure pick, the one background read with a query time limit,
  the in-memory counts) with unit tests, and a characterization test over the real controller (the test
  harness has no database, so the counts reader is injected; every existing menu test stays unchanged).
- `telegramController.js` (ask-first): about 15 lines. The builder gets the chat so a group never gets a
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
- The menu never waits for the database, with one bounded exception: the first draw of a process, when
  nothing has been read yet, waits at most 700 ms. `usageTracker.init()` reads the window at start-up
  (`warm`), so that draw normally has its row already. On a Monday the old row stays while the new week
  is read.
- The starred button's callback is `act:__fav__:<the tile's recorded name>`. The controller's `act:`
  handler ends a live flow (as a section tap does), remembers the tile's section for the Back footer,
  and opens the tile through the tile's own case. A button that names no tile draws the menu again.
  `usageTracker.classifyCallback` records the tap as the tile's own (`meta.via = 'fav'`).
- The row is drawn only on the first screen, only when the chat is the person's own
  (`String(chatId) === String(userId)`), never for a field role. The builder gained a third argument,
  the chat; both wrappers pass it.
- Settings `MENU_PERSONAL_TILES` (default 2; 1; 0 = no row; never more than 2; an unreadable sheet keeps
  the last value read).
- Controller: 22 lines added, 5 changed (one require, the builder's signature and row, the two
  wrappers, the `__fav__` branch of the `act:` handler, one comment).
- Tests: `test/unit/services/menuFavourites.test.js`, `test/characterization/menuPersonalRow.test.js`.
  In every other test the row does not exist: the harness has no database, so recording is off.

### The owner's live check

1. `/menu` on your phone: the grid as before; under it your own row, or no row when fewer than five
   days of taps are recorded for any tile outside your first screen.
2. Tap a starred tile: it opens as from its section.
3. `📋 More Options`: the full grid, no row. `⬅ Back`: the first screen with the row.
4. An employee's phone: their own two tiles, only ones they may open.
5. Settings row `MENU_PERSONAL_TILES` = `0`: within half a minute no menu has the row. Back to `2`.

### Limits

- The row means "most tapped": typed lines are not counted, and a tap on a tile's button anywhere
  counts (a reminder card too).
- A shared phone gets one row for everyone who uses it.
- A tile stays about four weeks after a person stops opening it.
- An old menu message left in the chat keeps the buttons it was drawn with.
- After a restart, if the database cannot be read, menus have no row until a read succeeds (asked again
  every ten minutes); the grid is not affected.
