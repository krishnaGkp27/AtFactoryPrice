# CARD-10 — the sale approval card says each thing once

**PROPOSAL ONLY (10-Dec-2026). Nothing is built. No file of the bot was changed.**

**PARKED by the owner on 11-Dec-2026:** "Document the above analysis to work on
it later." This file is that record. Nothing here is to be built, and its eight
questions (§6) are not to be asked again, until he comes back to it. When he
does, start from §3 (the proposal), §5 (what a build touches) and §6 (his
answers); the page with every card side by side is
https://claude.ai/artifact/Sd51yJAK5nn8ykETCKfnqi. The line numbers in §5 were
read on 10-Dec-2026 and must be read again before a build.

Owner, 10-Dec-2026, on a phone screenshot of the admins' sale message R-2BCF
(Kano office, 1B + 8t, design 9059):

> We have made multiple changes on the sales card, coming up through different
> types of entries made from different locations(Kano and lagos now). Still, I
> can see that there is multiple redundancy of repeated yards, like YD, which is
> occupying the space. First, let me know all the previous cards which were
> there and modified before. Analyse the current one, which I have attached
> above, and several other cards as mentioned above. Analyse all of them and
> let me know which one is compact, elegant, underlined, and highlighted. Let
> me know your proposal before implementation.

The page shown to him (today's card, every earlier card, cards A and B): https://claude.ai/artifact/Sd51yJAK5nn8ykETCKfnqi

## 1. Every card so far

The same two made-up sales were drawn by the code of each version (private
copies of each commit, run offline). K = the Kano sale of the screenshot (one
whole bale and eight single thans). L = nine Lagos bales of two designs.
"Lengths" = how many times `yd`, `yds` or `yards` is printed.

| Date | Change | K: lines · lengths | L: lines · lengths |
|---|---|---|---|
| 18-Jul | APU-1: `approvalCards.js` created (`fd8c9ae4`). One sale still had three texts: a 3-line summary from the Kano door (no bale numbers), a long card built in the controller for the Lagos door, a third for the reminder | 21 · 0 (the reminder) | 19 · 10 (transcribed from the controller template) |
| 22-Jul | CARD-2 (`99cd1728`): lines sorted design, shade, bale; a subtotal line per design on a card of several designs. Only the Snap cards changed visibly | same | same |
| 06-Aug | SAB-1 (`c2a07e33`): the inbox and reminder card look every piece up: design, shade, thans, yards, store on every line. *"I cannot see complete details in this approval."* | 22 · 14 | 21 · 12 |
| 10-Aug | CARD-3 (`a9b8da21`): each word once, pieces side by side under each shade, a Σ line, a legend. *"there is repetition of words like 'shade', 'bale', 'than'"* | 16 · 2 | 12 · 3 |
| 21-Aug, 29-Aug | CARD-4 (`f14ce968`): one card for every door. CARD-5 (`ed5f5ef7`): tallies in B and t | 16 · 2 | 12 · 3 |
| 10-Oct | CARD-6 (`50b76893`): one bale per line with its yards, colour names, the tally once, no `@` `#` `×`, no legend. *"reframe the layout in a more elegant manner"* | 24 · 14 | 16 · 12 |
| 18-Oct, 19-Oct | VRF-5 (`6780acd4`): the bill's order, ✅ / 🔴 at the end of the line. CARD-7 (`9cbe1e76`): serial numbers | 24 · 14 | 16 · 12 |
| 04-Nov | SELL-T3e (`63a0cda2`): a whole bale is one line. **Today's card** | 20 · 10 | 16 · 12 |
| 20-Nov | CARD-9 (`0dd5ab5f`): the frame became `🔔 Approval required · R-XXXX` / `From:` (every request type) | same | same |

From 06-Aug to 21-Aug the first message of each door still used its old text;
the card in the table reached admins through the inbox and the reminder.

**Which was best.** The August card (CARD-3 / CARD-5) was the most compact:
16 and 12 lines, a length written 2 or 3 times. It paid for that: pieces shared
a line and wrapped in the middle of a number on a phone, `@Lagos` and `#1`
became blue links, a short bale showed only as `×4`, and there was no place
for a serial number or a bill mark. Today's card (since 10-Oct) is the clearest
line by line and the longest. The repeated yards came back on 10-Oct, with one
bale per line.

## 2. What today's card says more than once

On the screenshot's sale (20 lines):

- the length, on every line: `yd` 10 times; 7 of the 9 pieces are 30 yd;
- a heading line for a shade that holds one piece: 6 of the 7 headings;
- the seller: `From: Muhammad` and again `🧑 Muhammad`;
- on a bill-checked card, the zero parts of the check line
  (`· 0 missing · 0 extra`): the line is 69 characters and wraps;
- on a card of several designs, a design with one line prints its length twice
  (on the design line and on the piece's line).

No rule and no recorded statement of the owner requires a length on every
line (searched: BUSINESS_RULES, every card spec, the comments in
`approvalCards.js`). Rule 6c only says yards "still print alongside" a
quantity.

## 3. The proposal

Two cards were shown. **Card A is recommended.** Card B is the shorter option
and has a price (rule B below).

### Card A

Today:

```
🧾 Sale · Kano office · 1B + 8t · 389 yd
🧑 Muhammad · 📅 09-Dec-2026

9059
 Shade 1
  1. 746 · 150 yd
  2. 749/5 · 30 yd
  3. 1216/6 · 30 yd
 Shade 2
  4. 751/2 · 30 yd
 Shade 3
  5. 755/1 · 30 yd
 Shade 4
  6. 758/2 · 30 yd
 Shade 6
  7. 765/2 · 30 yd
 Shade 7
  8. 768/4 · 29 yd
 Shade 8
  9. 770/2 · 30 yd
```

Card A:

```
🧾 Sale · Kano office · 1B + 8t · 389 yd
📅 09-Dec-2026

9059 · 30 yd a than
 Shade 1
  1. 746 · 150 yd
  2. 749/5
  3. 1216/6
 Shade 2
  4. 751/2
 Shade 3
  5. 755/1
 Shade 4
  6. 758/2
 Shade 6
  7. 765/2
 Shade 7
  8. 768/4 · 29 yd
 Shade 8
  9. 770/2
```

**Rule 1. The usual length is written once.**

- A design line names the usual length of its pieces: `9059 · 30 yd a than`,
  `44200 · 6B · 900 yd · 150 yd a bale`, or both when the design holds whole
  bales and single thans (`77014 · 180 yd a bale · 30 yd a than`, the kind
  with more lines first).
- When the design line with its tally and the usual length would pass 38
  characters (the width that fits the owner's phone with room to spare), the
  usual length goes on its own line under the design:
  `90266-H · 3B + 3t · 540 yd` / ` 150 yd a bale · 30 yd a than`. Neither
  kind is dropped.
- A printed line is a bale line (a whole bale) or a than line. A kind has a
  usual length when at least two of its lines have one length and that length
  is on more than half of that kind's lines.
- A line prints a length only when: it differs from the usual length of its
  kind; or its kind has no usual length (so a whole bale among thans shows its
  own: `1. 746 · 150 yd` under `9059 · 30 yd a than`); or the bill check
  names its bale (differs or missing); or the line carries a stock warning.
- A length that is not known prints `length not known`. It is never left
  blank: under this rule a blank means the usual length. A whole bale that
  holds a than of unknown length says so (`6101 · 120 yd + 1 than not
  known`) and is never compared with the usual length. Today such a bale
  prints the known sum alone and reads as a short bale.
- A design with one line prints no length on that line (it is on the design
  line, or on line 1 when the card has one design), unless the line is flagged
  or its length is not known.
- Whenever the bill check says "compare by hand" (its marks switched off above
  `BILL_MARKS_OFF_ABOVE_PCT`, or the bill could not be read), the rule is not
  applied: every line prints its length, as today.
- A design with no usual length (uneven thans) prints every length, as today.
- The two special groups (`⚠️ no available stock …`, `not resolved — …`)
  are printed exactly as today, and a decided record heads neither.
- Line 1 and the per-design tallies do not change.
- In the build, the width is a rough budget: count an end mark (✅ 🔴 ⚠️) as
  two characters.

**Rule 2. The bill check line drops its zero parts.**
`🔬 Bill check (local): 7 confirmed · 2 differ ⚠️`. The tail (`than not
checked`, the mark, `marks off, compare by hand`) and the detail lines under
it stay. When nothing was compared the tail stands alone
(`🔬 Bill check (local): 8 than not checked ◍`); when there is no tail
either, the line stays as it is.

**Rule 3. The seller is named once.** The admins' message and its reminders
open with `From: <name>`. The seller line prints only when another person
sold the goods, as the inbox does since CARD-6. The decided record and the
revert card have no `From:` line and keep the seller.

**Rule 4. Bold and underline, in the admins' message and its reminders.**
Bold: the tally on line 1 and the customer's name. Bold and underlined: each
design number. No length is made bold (a length printed on a line is the
highlight; the 🔴 stays the only "check this" sign). The inbox, the seller's
own card and the web page stay plain text. Line 1 has older faults (section 7:
the bale count, the store, a total that leaves out an unknown length): fix
them before, or with, making its tally bold.

```
🧾 Sale · IDUMOTA · **9B · 1,318 yd**
📅 09-Dec-2026

__**9045**__ · 3B · 418 yd · 150 yd a bale
 1 - Dark Brown
  1. 6496 · 118 yd ✅
  2. 1148 ✅
  3. 6487 ✅
__**44200**__ · 6B · 900 yd · 150 yd a bale
 2 - Navy Blue
  4. 601 ✅
  5. 483 · 150 yd 🔴
  6. 490 ✅
  7. 577 ✅
  8. 585 ✅
  9. 587 · 150 yd 🔴
🔬 Bill check (local): 7 confirmed · 2 differ ⚠️
  ⚠️ 483 (bill reads 488) · 587 (qty)
```

More cards under rules 1 to 3:

```
🧾 Sale · Kano office · 3B + 3t · 625 yd
📅 09-Dec-2026

77014 · 180 yd a bale · 30 yd a than
 3 - Navy Blue
  1. 1070/2
 11 - Wine
  2. 1091
  3. 1100
 14 - Bottle Green
  4. 1082
  5. 1085/1
  6. 1085/3 · 25 yd
```

```
🧾 Sale · Kano office · 5t · 145 yd
📅 09-Dec-2026

5005
 Shade 2
  1. 3301/1 · 27 yd
  2. 3301/2 · 31 yd
  3. 3301/3 · 28 yd
  4. 3301/4 · 26 yd
  5. 3301/5 · 33 yd
```

```
🧾 Sale · IDUMOTA · 1B · 150 yd
📅 09-Dec-2026

9045
 1 - Dark Brown
  1. 1148
```

### Card B (optional): a colour set writes the shade on every line

Inside the owner's rulings the screenshot's card cannot lose lines: one piece
per line, serial numbers aligned, the numbers in one column, a heading per
shade. Card A is therefore as tall as today (20 lines).

**Rule B.** Decided per design. When the shades of a design hold fewer than
two pieces on average (a colour set), each piece's line carries its shade and
the design prints no heading lines. The length keeps its place right after the
number. Any other design keeps its headings. A design also keeps them when one
of its lines would pass 38 characters (long colour names, a store per line).
The width is measured at the line's widest state (with its length and a bill
mark), so a card never changes shape when the bill is checked or a line is
flagged.

```
🧾 Sale · Kano office · 1B + 8t · 389 yd
📅 09-Dec-2026

9059 · 30 yd a than
  1. 746 · 150 yd · Shade 1
  2. 749/5 · Shade 1
  3. 1216/6 · Shade 1
  4. 751/2 · Shade 2
  5. 755/1 · Shade 3
  6. 758/2 · Shade 4
  7. 765/2 · Shade 6
  8. 768/4 · 29 yd · Shade 7
  9. 770/2 · Shade 8
```

Its price, to be told plainly: the word `Shade` is on every line (9 times
where today has 7), which is the kind of repetition the owner objected to on
10-Aug and on 10-Dec; and for these cards it reverses the shade heading of
CARD-6 and UX-2 rule 2 ("design is a header line, shades are bullets"). Three
independent reviews put card A first for that reason.

| Sale | Today: lines · lengths | Card A | Card B |
|---|---|---|---|
| Kano colour set (the screenshot) | 20 · 10 | 20 · 4 | 13 · 4 |
| Lagos, 9 bales, 2 designs | 16 · 12 | 16 · 6 | as A |
| The same, bill checked | 18 · 12 | 18 · 8 | as A |
| 25 bales, one design | 30 · 26 | 30 · 3 | as A |
| 60 bales | 66 · 61 | 66 · 5 | as A |
| Kano, two designs, 13 thans | 23 · 16 | 23 · 7 | as A |
| 3 bales + 3 thans | 13 · 7 | 13 · 4 | as A |
| Two stores | 10 · 5 | 10 · 2 | as A |
| Uneven thans | 10 · 6 | 10 · 6 | as A |
| Single bale | 6 · 2 | 6 · 1 | 5 · 1 |

## 4. What does not change

One bale or than per line. Serial numbers and their alignment. The bill's
order and the ✅ / 🔴 at the end of the line. The B / t tally. Colour names.
The store on line 1 or on each line. Warnings as full sentences at the foot.
The frame. What is sold, approved or booked. The return card (it writes `yd`
on every line too; the owner is asked whether it should follow).

## 5. What building it touches

One builder draws every sale card: `approvalCards.buildSaleCard`, reached
through `buildSaleBundleCard`, `buildSellPackageCard` and
`buildCardFromActionJSON`.

| Rule | Files | Needs the owner's word |
|---|---|---|
| 1, 2, B | `src/services/approvalCards.js` and tests. Measured on a private copy: about 22 tests in 11 files change (`saleBundleCard`, `approvalCardsDecided`, `billOrderAndMarks`, `saleDocVerify`, `approvalsInboxFixes`, `saleCardConvergence`, `sellKanoSaleChain`, `sellThanList`, `snapSaleFlow`, `billRecheckDoor`, `vision/localReaderPieceCount`). Every return test still passes. The seller's own confirm card, its sealed receipt and the Snap cards change with it (the same builder) | no |
| 3 | one `requester` argument where the card is built: `bundleSaleFlow.js` (~1387), `snapSaleFlow.js` (~666, ~819), `approvalReminder.js` (~137), `approvalGate.js` (~408): free. `telegramController.js` (~7714, the Sell Bale submit): **ask-first**. Without that line the Sell Bale message keeps the seller while its reminders drop it. The comparison is by display name, as in the inbox today (two people with one name would hide a real seller) | one controller line |
| 4 | the builder emits private marker characters only when asked (the same call sites as rule 3, the controller line included); `approvalEvents.js` **ask-first**, two lines: convert the markers after escaping (~2056) and strip them in the plain-text fallback (~2097). The inbox (legacy Markdown, cannot underline, breaks on bold around an escaped name), the seller's card (no formatting mode) and the web page get no markers | `approvalEvents.js` + the same controller line |

`risk/evaluate.js` is never involved. No sheet, Settings key or action code.

## 6. Decisions owed

1. Card A, rules 1 and 2. Recommended.
2. Rule 3 with the one controller line. Recommended.
3. Rule 4 with `approvalEvents.js`. Recommended.
4. Card B. Not recommended now: see card A live first.
5. The older faults below (a very long sale, the bale count, a total that
   leaves out an unknown length without saying so). Recommended.
6. `Mixed` for a bale with no shade on the sale card. Recommended (rule 1f).
7. The same rule 1 on the return card. Recommended as a second step.
8. One test message with a real Telegram table. Not needed; his choice.

## 7. Found on the way (older than this proposal)

- **A very long sale reaches nobody.** No sale surface cuts a card. Above
  4,096 characters (after formatting) the admins' message fails twice
  (MarkdownV2, then plain) and the inbox render throws, so no admin receives
  it. That is about 175 than lines today and about 265 under rule 1. Proposed
  fix: the pieces that do not fit are named by number only on a run-on line
  (`utils/textBudget`), so every number still shows; line 1 counts everything.
- **Line 1 can count one bale too few.** `baleCount` uses the distinct bale
  NUMBERS, so two different bales with one number in two stores count as one
  (the design lines count them right). New duplicates cannot enter the sheet
  since PL-3; old ones can still meet on a sale. Fix: count by bale uid, or by
  store and number.
- **A bale with no shade prints no shade line** on the sale card, while rule
  1f, MIX-1's table ("a sale item") and the return card say `Mixed`.
- **A length that is not known prints nothing** today and the totals leave it
  out without a word; a folded whole bale that holds such a than shows the
  known sum only. Rule 1 prints `length not known` on the line. Proposed fix
  for the totals: one full sentence at the foot (`⚠️ 1 than has no length on
  record: the total leaves it out.`).
- **Line 1 names one store** although one item's store is not known (an item
  the bot could not place).
- `esc` in `approvalEvents.js` does not escape a backslash: a free-text
  value that ends in one sends the message to the plain-text fallback today.

## 8. Other sale screens

The approval card is one layout for every door since CARD-4. The screens a
seller sees before it are not. Not part of this proposal.

| Screen | How it writes a piece |
|---|---|
| Typed sell line, review card (`bundleSaleFlow`) | `📦 1100 · 77014 · Shade 11 — than 1, 2, 3 · 90 yd` |
| Sell Bundles cart | `· Bale 1100 — #1, #2 = 90 yd`; than chips `#3 · 30y` |
| Sell Bale review (`sellBaleFlow`) | `📦 Bale 1003: 9060-B, 7 thans, 210 yds` |
| Snap Sale | `✅ 896 — 77016 · IDUMOTA · 2 thans · 60 yds` |
| Sealed Sell Bale receipt (controller) | `9 Bales (44 thans), 1,318 yards` |
| 🛂 Approvals list row | `KAN · 1B, 3T · 90yd — Abdul` |

Yards are written `yd`, `yds`, `yards`, `y` and `90yd`.

## 9. What a Telegram message can show (Telegram's own pages, 10-Dec-2026)

- Bold: yes. Underline: only in MarkdownV2 (`__x__`), HTML (`<u>`) or
  entities; legacy Markdown, which the bot uses almost everywhere, cannot.
- No text colour and no highlighter in a normal message.
- A normal message is 1 to 4,096 characters, counted after formatting.
- Columns cannot line up in the proportional font; a fixed-width block can,
  but nothing inside it can be bold.
- **Rich messages** (Bot API 10.1, 11-Jun-2026; compact tables from 10.3):
  real tables of up to 20 columns, marked text, headings, 32,768 characters,
  an inline keyboard. `node-telegram-bot-api` 0.66.0 has no method for
  them, and nothing is known here about how older apps show one. A table would
  write Bale, Shade and Yd once as column headings. Not proposed now; a first
  step would be one test message to the owner's phone.

## 10. How it was checked

- History: four readers rendered both sales with eight private copies of the
  code; a fact-checker re-ran four of them and the current code and confirmed
  every count. Of 19 statements prepared for the owner none was false; ten
  were made more exact.
- Round 1: two designers working blind (both arrived at "the usual length
  once"; neither folded a shade), three critics (rulings and wording; edge
  cases by running a prototype on 30 made-up sales; the code surface), each
  checked by a second reviewer: 39 findings, 35 confirmed, 4 plausible, none
  refuted. Taken from them: `30 yd a than` in place of "each" (false beside a
  whole bale); a flagged line always shows its length; no bold on lengths;
  `length not known`; rule 3 is not text-only; the inbox cannot carry the
  emphasis.
- Round 2, on the corrected cards: the reading critic and its second reviewer
  found a fold of one-piece shades misleading (a folded line read as part of
  the shade above it) and put card A first (9 findings: 8 confirmed, 1
  plausible). The running critic drew about 45 more made-up sales with the
  frozen prototype and its second reviewer checked each point (20: 19
  confirmed, 1 plausible). Taken from them: the usual length on its own line
  when the design line gets long; every length when the bill could not be
  read; a bale with an unknown than says so; the bill check line when nothing
  was compared; card B decided per design with a width measured at its widest
  state. Their overall answer: fit to be shown as a proposal, card A first.
  Card B's final form (the shade on every line of a colour-set design) was
  attacked in round 1 for the repeated word and is shown as an option only.
- The cards in this file were drawn offline from the bot's own enriched items
  by a scratch prototype (not in the repository). Nothing ran on a phone.

## 11. Considered and not proposed

- One line per shade with several pieces side by side (CARD-3's form): undoes
  the rulings of 10-Oct, 18-Oct and 19-Oct.
- Folding only a shade that holds one piece: the folded line sits under
  another shade's heading and reads as part of it.
- The usual length once per card on the date line: far from the lines it
  governs, and designs can differ.
- `30 yd/t`: a new notation; the B and t suffixes are for quantities.
- Bold on a length that differs: a second "look here" beside the 🔴.
- A fixed-width table: nothing inside it can be bold or underlined, and how it
  wraps on a phone cannot be checked here.
- Ranges of bale numbers (`4001–4011`): the approver ticks each bale.

## 12. Reference logic

The logic of the scratch prototype that drew the cards above and was run on
about 75 made-up sales by the reviewers. It is not product code and is not in
the repository; a build re-implements it inside `buildSaleCard`. `g` is one
design group, `g.shades[].items[]` its printed lines after the whole-bale
fold (`kind` = `bale` or `than`, `yards`, `noStock`, `flagged` = the bill
check names this bale as differing or missing), `m.several` = the card has
several designs, `m.marksOff` = the bill check says compare by hand,
`g.special` = one of the two special groups. `seg`, `join`, `yd`, `pad` and
`flags` only build text. Not in the prototype: the bale that holds a than of
unknown length (rule 1), and the cut for a card longer than one message.

```js
function usualByKind(g) {
  const out = {};
  for (const kind of ['bale', 'than']) {
    const lines = g.shades.flatMap((s) => s.items).filter((i) => i.kind === kind);
    const known = lines.filter((i) => i.yards > 0);
    if (known.length < 2) continue;
    const freq = new Map();
    known.forEach((i) => freq.set(i.yards, (freq.get(i.yards) || 0) + 1));
    const [value, n] = [...freq.entries()].sort((x, y) => (y[1] - x[1]) || (y[0] - x[0]))[0];
    if (n >= 2 && n > lines.length / 2) out[kind] = { kind, yards: value, lines: lines.length };
  }
  return out;
}

/**
 * What a line says about its own length:
 *   - its kind (whole bale / single than) has a usual length that the design line names: nothing when the line
 *     has that length, else its own figure;
 *   - its kind has no named usual length: always its own figure (as today);
 *   - a line the bill check flags (red dot) or that carries a warning ALWAYS prints its own length;
 *   - a length that is not known is never left to read as the usual one.
 * No line is made bold for its length: a length printed on a line already is the highlight.
 */
function ownLength(i, named, special) {
  if (special) return i.yards ? seg(yd(i.yards)) : null;         // a number the bot could not place: as today
  if (!i.yards) return seg('length not known');                 // never left to read as the usual length, or as nothing
  const mine = named[i.kind];
  if (!mine) return seg(yd(i.yards));                            // its kind has no named usual length: as today
  if (i.yards === mine.yards && !i.noStock && !i.flagged) return null;
  return seg(yd(i.yards));                                       // different, or a line the bill check or a warning names
}

/** The words on the design line: "30 yd a than", "150 yd a bale", or both (the kind with more lines first). */
const KIND_WORD = { bale: 'a bale', than: 'a than' };
function usualWords(named) {
  return Object.values(named).sort((a, b) => (b.lines - a.lines) || (a.kind === 'bale' ? -1 : 1)).map((u) => `${yd(u.yards)} ${KIND_WORD[u.kind]}`);
}
const LINE_MAX = 38; // the owner's phone shows 39 to 40 characters on a line

function plan(m, o) {
  // the usual lengths each design line names; when the design line would not fit the phone they go on a line below
  const perGroup = m.groups.map((g) => {
    const named = (o.usual && !g.special && !m.marksOff) ? usualByKind(g) : {};
    const tally = (m.several && !g.special) ? [g.counts, g.yards ? yd(g.yards) : ''].filter(Boolean).join(' · ') : '';
    const wide = [...[g.label, tally, ...usualWords(named)].filter(Boolean).join(' · ')].length > LINE_MAX;
    return { g, named, tally, usualBelow: wide && Object.keys(named).length > 0, alone: !!o.usual && !g.special && !m.marksOff && g.n === 1 && g.yards > 0 };
  });
  // Rule B (card B) — decided PER DESIGN: a design whose shades hold fewer than two pieces on average (a colour
  // set) writes the shade on every piece's line and prints no heading lines. Any other design keeps its headings.
  // A design also keeps its headings when one of its lines would outgrow the phone.
  const w = String(m.total).length;
  const lineOf = (pg, s, i, inl) => {
    const quiet = pg.alone && !i.noStock && !i.flagged && i.yards > 0;
    const own = quiet ? null : ownLength(i, pg.named, pg.g.special);
    const body = join([i.token, own, inl && s.heading ? s.heading : '', i.store]); // the length keeps its place right after the number
    return [seg(`  ${pad(i.serial, w)}. `), ...body, seg(flags(i))];
  };
  const fold = new Set();
  for (const pg of perGroup) {
    const headed = pg.g.shades.filter((s) => s.heading);
    const under = headed.reduce((n, s) => n + s.items.length, 0);
    if (o.inline !== 'auto' || pg.g.special || !headed.length || under >= 2 * headed.length) continue;
    // measured at its WIDEST possible state (every line with its length and a bill mark), so the shape of a
    // card never changes when the bill is checked, a line is flagged, or the request is decided
    const worst = (s2, i) => [...`  ${pad(i.serial, w)}. ${[i.token, i.yards ? yd(i.yards) : 'length not known', s2.heading, i.store].filter(Boolean).join(' · ')}`].length + 3;
    const widest = Math.max(...headed.flatMap((s2) => s2.items.map((i) => worst(s2, i))));
    if (widest <= LINE_MAX) headed.forEach((s2) => fold.add(s2));
  }
  return { perGroup, lineOf, fold };
}

/** The bill check line without its zero parts: "7 confirmed · 2 differ" (the tail and the marks stay). */
function billLine(l) {
  const m = /^(🔬 Bill check[^:]*: )(\d+) confirmed · (\d+) differ · (\d+) missing · (\d+) extra(.*)$/u.exec(l);
  if (!m) return l;
  const parts = [[m[2], 'confirmed'], [m[3], 'differ'], [m[4], 'missing'], [m[5], 'extra']].filter(([n]) => Number(n) > 0).map(([n, w]) => `${n} ${w}`);
  if (parts.length) return `${m[1]}${parts.join(' · ')}${m[6]}`;
  const tail = m[6].replace(/^ · /, '');
  return /^\d/.test(tail) ? `${m[1]}${tail}` : l; // nothing compared: "5 than not checked" alone
}
```
