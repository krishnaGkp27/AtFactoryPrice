# PWK-1 — 📷 Photo Work: designs without a photo, assigned and reminded

**Status:** SHIPPED 04-Dec-2026 (Telegram). Reviewed once (21 findings, none serious; 19 closed, two left as §9b says), then checked again.

## The owner's words (04-Dec-2026)

> "Right now, there are many designs available in the sheet which are not
> associated with the image. I want to build a feature where a reminder needs
> to be sent with the design number that doesn't have the image associated,
> for the admin. The admin will allocate this work to the member of Telegram
> employed under it, like Abdul or Yarima, and they will get a reminder as
> set (daily, 6 hours or any other) by the admin."

On the proposal (cards shown, four choices with a recommendation each): **"go"**.

## Locked decisions

| # | Decision |
|---|---|
| D1 | A design **has no image** when it has no approved (`active`) catalogue photo at all — any container counts. Shade (garment) photos are not part of this. |
| D2 | Only designs with **stock on the shelf** (at least one `available` Inventory row) count. A sold-out design is not chased. |
| D3 | Reminders go out **08:00 to 18:00 Lagos time, Monday to Saturday**. |
| D4 | The admins' daily card is **on from day one, at 09:00**, and is sent only when something is missing. |
| D5 | Yes to: one new Postgres table; a small controller addition (the tile, its callback route, and opening the upload door on a given design). |
| D6 | The photo's own approval is unchanged: the existing upload door, one admin approves, never the uploader. No new action code. |

## 1 · What counts

`missing` = every design with available stock (D2) and no `active` DesignAssets
row (D1), compared trimmed and upper-cased. Derived at read time from the two
sheets; nothing about it is stored. Order: most stock first (available thans,
then yards), then the design number.

A design whose photo has been uploaded and waits for approval is still
missing, and is shown apart as **waiting for approval**: it is not offered
for upload again. It waits only while its approval request is still open in
🛂 Approvals: a rejected upload, or an upload left behind with no open
request, puts the design back among the ones left.

## 2 · The admins' card

Once a day at the first check at or after the set hour (D4) and before the
reminders' closing hour — never in the evening or at night after a deploy —
on a working day (D3), only when `missing` is not empty, to every admin through the 🔔 Notifications feed (a new entry
`Designs without a photo`, default ON, each admin may switch it off):

```
📷 Photos needed · 14 designs
9059 · 9060 · 44200 · 77018 · 9037-D …and 9 more
With Abdul: 6 · With Yarima: 0 · Not assigned: 8
[👤 Assign]  [📋 Show all]
```

First line = the count. Second line = up to five designs, then `…and N more`.
Third line = one figure per person who holds an assignment, then the designs
nobody holds, then `Waiting for approval: N` when uploads wait; the line is
left out when nobody holds any and nothing waits.
Once a day across redeploys (Postgres `job_runs`).

## 3 · The tile

📦 Inventory → 🎨 Designs → **📷 Photo Work** (`photo_work`, callbacks `pwk:`).

- An **admin** sees the same card as above plus one line per assignment
  (`👤 Abdul · 6 left · every 6 hours · next 14:00`) with `🔔 Remind now` and
  `⏹ Stop` for each, and `👤 Assign` · `📋 Show all`.
- An **employee** who holds an assignment sees their own card (§5). An
  employee who holds none: `📷 No photo work is assigned to you.`
- The tile is offered to admins, and to any employee whose department lists
  `photo_work` OR `upload_design_photo` (so the people who can upload can
  open it without a second sheet edit). One exception keeps a habit intact:
  a department whose ONLY Inventory tile is Upload Product Photo keeps that
  tile on its main menu as before and gets no second tile — that person
  reaches the work from the reminder card.

`📋 Show all` lists every missing design, twelve to a page, each with its
stock in the rule-6c grammar and who holds it:
`9059 · 12B + 3t · Abdul` / `9060 · 4B · not assigned` / `44200 · 39B · ⏳ waiting for approval`.

## 4 · Assign — three taps, nothing typed

1. **Who** — `👤 <name>` per active employee (admins and field roles —
   marketer, salesman, customer — are not offered), eight to a page. A person
   whose department cannot open the upload door is marked `🔒` and, when
   picked, the next screen says so in one line:
   `⚠️ Yarima cannot open 📷 Upload Product Photo yet — add upload_design_photo to their department.`
   (the assignment may still be made).
2. **Which** — `✅ All N not assigned` or `☑ Pick designs` (☐/☑ ticks, twelve
   to a page, `✅ Continue (n)`). Designs another person already holds are not
   offered; designs waiting for approval are not offered.
3. **How often** — `🔔 Once` · `🔁 Every 6 hours` · `🔁 Every 12 hours` ·
   `🔁 Daily` · `🔁 Every 2 days`.

Then the employee's card goes out **at once** (the admin's own act, whatever
the hour) and the admin's screen returns to the tile with
`✅ 6 designs given to Abdul · every 6 hours`.

One live assignment per person: assigning again to the same person ADDS the
designs to it and sets the new interval. Any admin may assign, remind or stop.

## 5 · The employee's card

One live card per person: each reminder deletes the previous card and sends a
new one, so it arrives as a notification.

```
📷 Photos to upload · 6 left
From Krishna · every 6 hours
⏳ 2 waiting for approval
[📷 9059] [📷 9060]
[📷 44200] [📷 77018]
…
```

- `N left` = the designs of the assignment that are still missing and have no
  upload waiting. One chip per design, two to a row, at most twelve chips,
  then `…and N more` in the text.
- `From <assigner>` · the interval in words (`once` · `every 6 hours` ·
  `every 12 hours` · `daily` · `every 2 days`).
- The waiting line is shown only when it is not zero.
- A chip (`pwk:u:<assignment>:<index>`, session-free) opens the existing
  📷 Upload Product Photo door **already set to that design** (its container
  step comes next). A person whose department cannot open that door is told
  `🔒 You cannot upload photos yet. Ask an admin to add upload_design_photo to your department.`
  A design that got its photo meanwhile answers `✅ 9059 has its photo now.`
  and the card is redrawn.

The card that a newer one replaces is deleted; when Telegram no longer
allows that (a card older than 48 hours) its buttons are taken away instead,
so an old card never keeps live chips. A chip for a design with no stock left
answers `<design> has no stock on the shelf now — no photo needed.`

If the card cannot be delivered at all (the person never opened the bot, or
blocked it) the admin who assigned is told once — `Could not reach <name> —
the photo work card was not delivered. They must open the bot once (press
Start); it is tried again tomorrow, or tap Remind now.` — and the card is
tried again a day later (sooner when the interval is shorter), also for
`Once`.

Reminders obey D3: one that falls due outside 08:00–18:00 Mon–Sat waits for
the window to open. `Once` sends the first card only; the assignment stays
(the designs remain "with Abdul") until it is done or stopped.

## 6 · It closes itself

At every reminder tick and every time a card is drawn the assignment's list
is the stored designs ∩ `missing`. When nothing is left AND nothing waits for
approval:

- the employee's live card becomes `✅ All photos done — thank you.`;
- the admin who assigned it is told `✅ Abdul finished the photo work · 6 designs.`;
- the assignment is closed (`done`).

A design that sold out drops off the list by itself too (D2).
`⏹ Stop` closes an assignment (`stopped`): the employee's card becomes
`⏹ Photo work stopped by Krishna.` and its designs are not assigned again.

## 7 · Where it lives

- **Postgres** `photo_work` (migration `007_photo_work`; 006 stays reserved
  for WA-1): `id` · `assignee_id` · `assigned_by` · `designs` (jsonb array,
  in the order given) · `interval_min` (0 = once) · `status`
  (`active` | `done` | `stopped`) · `created_at` · `last_sent_at` ·
  `next_due_at` · `sent_count` · `card_chat_id` · `card_message_id` ·
  `ended_at` · `ended_by`. Operational state (rule 10): no sheet, no column.
- Without a database (tests, a local run) the repository keeps the same rows
  in memory, so every screen and the scheduler behave the same.
- The scheduler ticks every five minutes: due reminders, then the admins'
  daily card. A redeploy loses nothing.

## 8 · Settings

| Key | Default | Meaning |
|---|---|---|
| `PHOTO_WORK_ENABLED` | 1 | 0 (or off / no / false) = no admin card and no reminders are sent; the tile still shows the list |
| `PHOTO_WORK_ADMIN_CARD` | 1 | 0 (or off / no / false) = the admins' daily card is not sent |
| `PHOTO_WORK_ADMIN_HOUR` | 9 | Lagos hour of the admins' daily card |
| `PHOTO_WORK_FROM_HOUR` | 8 | reminders start at this Lagos hour |
| `PHOTO_WORK_TO_HOUR` | 18 | and stop at this hour |
| `PHOTO_WORK_DAYS` | `Mon,Tue,Wed,Thu,Fri,Sat` | the days reminders and the admin card go out; a range reads too (`Mon-Sat`) |

## 9 · What does not change

The upload door's own steps and its approval; DesignAssets; every sheet; who
approves a photo; `risk/evaluate.js`; `approvalEvents.js`. The one controller
change: the `photo_work` tile, the `pwk:` route, and an optional design on
`startDesignAssetUploadFlow` so a chip can open the door at a design (its
container step is anchored like the door opened from its own tile).

## 9b · Left as it is

- When a second admin assigns more designs to a person, the "finished"
  notice goes to that second admin only.
- With two machines running for a moment during a deploy, the admins' daily
  card can arrive twice that morning (an employee's card cannot).
- A reminder whose send timed out although Telegram delivered it is sent
  again at the next check; the first copy keeps its chips.
- The admins' card reports what is missing at the first check of the day; a
  design that loses its photo later that day is on the next day's card.

## 10 · Owner steps

1. Departments sheet → add `upload_design_photo` to the department of every
   person who will take photos (Abdul, Yarima). Without it they can read the
   list but cannot open the upload door.
2. Live check: 🎨 Designs → 📷 Photo Work → 👤 Assign → Abdul → All → Every 6
   hours. On Abdul's phone: the card → tap a design → the upload door opens on
   it → send the photo → Submit. Approve it: the design leaves both cards.
