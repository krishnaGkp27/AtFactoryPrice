# BCD-1 — the bale card says where each than is

**Built 20-Dec-2026. Deployed 20-Dec-2026 on the owner's word ("Yes, deploy the bale card change"), on top of the
transfer release TRF-26 that another session had deployed that morning. Before the deploy it was tested offline only.**

## The owner's words

20-Dec-2026, with the bale card of 6147 (four thans sold at Kano office, than 5 moved to
Lagos by transfer `16Dec·01`): "I can see the bail 6147 is still showing in the Kano office,
even after I approved it for transfer. Why is it show in kano office". On the layout shown the
same day (transfer cards and the bale card): **"Go with the build only for bail card."**

## What was wrong

The bale card (typed `6147`, `Bale 6147`, `Bale details of 6147`) printed ONE store for the
whole bale: the store of the bale's first row (`inventoryService.getPackageSummary`,
`thans[0].warehouse`). A transfer moves only the thans that are on the shelf, and a sold than
keeps the store it was sold from. So a bale part sold in one store, with the rest moved to
another, still read as the first store. A than on the road was drawn like a sold than (red, no
buyer) and was in neither total.

## What the card does now

A bale whose thans all sit in **one store, with nothing on the road, reads exactly as before**
(byte for byte: `Indent: … | Warehouse: …`).

A bale whose thans sit in **more than one store, or with a than on the road**:

```
📦 Bale 6147
Design: 9043-B | Shade: 9
Indent: ST/1321
Stores: Kano office (4 sold) · Lagos (1 on the shelf)
Price: 3,500/yd

Thans (1/5 available):
🔴 Than 3: 30 yds → Qaribullah (13-Jul-2026) · Kano office
🔴 Than 2: 30 yds → Qaribullah (06-Aug-2026) · Kano office
🔴 Than 4: 30 yds → Qaribullah (18-Aug-2026) · Kano office
🔴 Than 1: 30 yds → ABBA (27-Feb-2026) · Kano office
🟢 Than 5: 30 yds · Lagos

Available: 1 thans, 30 yds | Sold: 4 thans, 120 yds
```

- The `Stores:` line names each store in the order of the thans, with its counts
  (`4 sold`, `1 on the shelf`, both when a store holds both).
- A than on the road: `🚚 Than 5: 30 yds · on the road to Lagos`; the `Stores:` line ends
  `on the road to Lagos (1)`; the last line gains `| On the road: 1 thans, 30 yds`.
  A whole bale on the road is drawn this way too.
- The price line is unchanged (shown to whoever could see it before).
- A store name is escaped, so a name with `_` or `*` cannot make Telegram refuse the card.
- A than with no store recorded does not make a second store by itself: only two NAMED stores, or
  a than on the road, change the card. In a card that is changed, such a than reads
  `· store not recorded`, and a than on the road with no destination
  `· on the road, destination not recorded`.
- Each than line spells its store the way the `Stores:` line does (the first spelling met).
- A status the card does not know is named by its own word (`Lagos (1 reserved)`).
- When one than number sits in two stores, the bale is not one bale: the card adds
  `⚠️ A than number repeats in two stores: two bales carry this number.` under the `Stores:` line
  (old stock where two bales share a number; before, such a card read as one bale in the first
  row's store).

## Code

- `src/utils/baleCardPlaces.js` (new, pure): `of(thans)` → `split`, `line`, `iconOf`, `tailOf`,
  `roadThans`, `roadYards`.
- `src/services/inventoryService.js` `getPackageSummary`: each than carries its `warehouse`.
- `src/controllers/telegramController.js`, the `package_detail` case (owner approved "about six
  lines in the main controller file for the bale card"): 11 lines added, 4 changed, one require.
- No sheet, Settings key, action code or approval change.

## Tests

`test/unit/utils/baleCardPlaces.test.js` (16) and `test/characterization/baleCardStores.test.js`
(7, the real controller on a bot that refuses what Telegram refuses).

## Review

Two independent reviewers (the card through the real controller against the code before it; the
callers, the helper and the tests), each finding attacked by a second reader: 7 findings, all
confirmed, none major (2 minor, 5 small). All closed in the helper with tests: the four bullets
above, and a test for the escape of a destination on the road. Confirmed by run: a one-store card
is byte for byte the card of the commit before (admin and employee; all on the shelf, all sold,
mixed, one store spelled three ways, an unknown status); every typed door reaches the same card in
every `AI_TEXT_PARSER` mode; no new way for Telegram to refuse the card (a bale whose first row's
store held `[` or `_` used to be refused and is now delivered); a 60-than split bale is cut at line
breaks; no other caller of `getPackageSummary` stores or compares the new field; only staff reach
the card. The corrections after the review were checked by their tests and the gate, not by another
reviewer.

## Not done (the owner's word)

- The transfer cards and the dispatcher's picker: no longer open. TRF-26 (another session, live since
  20-Dec-2026) counts a bale that is not complete in its store as loose thans on every transfer door,
  which is what the marker layout shown the same day asked for. Nothing of that layout was built here.
- 📋 List Bales still prints the store of a bale's first row (`6147 · Kano office · 1/5t`), and the
  Edit Bale refusal names the first row's store.
- The card does not say how a than came to be where it is.

## The owner's live check

1. Type `6147`. The card reads `Stores: Kano office (4 sold) · Lagos (1 on the shelf)` and than 5
   ends `· Lagos`.
2. Type a bale that sits in one store. Its card reads as it always did.

## The deploy

While the build waited for the owner's word, `main` moved: TRF-26 (a transfer carries complete bales and
loose thans) went live. The three commits were put on top of that code unchanged (the same change to
every file; the controller's two places do not meet TRF-26's three). The full gate was run on exactly that
code before the push: 5,572 tests pass, smoke 614, lint 0 errors. The combination was not read by another
reviewer: TRF-26 does not touch the bale card, `getPackageSummary` or the helper.
