# STG-1 — a container waiting for approval survives a restart

Built 04-Dec-2026 (on the session branch; deployed when the owner says his
containers are in).

Owner, 04-Dec-2026, on the five improvements proposed after the container of
invoice SA/2026/594: "Go with the recommendation of others." Item 5 of that
list: *a waiting container survives a restart — the waiting rows move from
the bot's disk into the database; needs your yes for one new database table.*

## 1. What was there

A whole container is too large for one ApprovalQueue cell (about 50,000
characters). Above 400 than rows the Add Stock door therefore keeps the rows
**outside** the request (PL-1): the request carries a fingerprint
(`stagedSha256`, the SHA-256 of the rows) and a file path
(`balesStagedPath`, `data/uploads/pl-<first 16 of the fingerprint>.json`).

That file was the only copy, and it sat on the bot's own disk. Every push to
`main` replaces that disk. So a deploy between ✅ Submit and the second
admin's ✅ Approve lost the container: the Approve answered `Staged container
file is gone (bot restarted since submission). Please re-upload the packing
list and submit again.` and wrote nothing. That is the safe answer, but it
made "upload in one sitting, nothing deployed in between" a rule the owner
had to keep by hand. On 03-Dec-2026 another session deployed four times
while the 730-bale container waited.

## 2. Now

The rows wait in **two** places: the same file, and Railway Postgres.

| Moment | What happens |
|---|---|
| ✅ Submit (more than 400 rows) | The file is written as before. The same bytes are saved in the table `staged_uploads`, keyed by the fingerprint, and the request is marked `stagedInDb` when the database took them. Uploads older than 30 days that nobody approved are swept in the same step. |
| ✅ Approve | The file is read first, exactly as before. When it is gone, or fails its fingerprint, the database copy is read. Either copy is used only when its bytes hash to the fingerprint on the request. |
| The container is in the sheet | Both copies are removed. |

Nothing else changed: the request, the cards, the unique-bale-number rule,
the one lock, the receipts, the books.

### What the approving admin is told when the rows cannot be used

| Case | Message | The request |
|---|---|---|
| No copy anywhere (a request raised before this change and a restart since; a request older than 30 days; the database did not take the rows at Submit and the bot restarted). Also: such a request when the database cannot be asked at all — it has no copy there to wait for | `Staged container file is gone (bot restarted since submission). Please re-upload the packing list and submit again.` (unchanged) | stays waiting; reject it and send the file again |
| A copy exists and fails its fingerprint, and no good copy is found | `Staged container file failed integrity check. Please re-upload the packing list and submit again.` (unchanged) | stays waiting |
| The bytes are not a list of rows | `Staged container file is corrupted. Please re-upload the packing list and submit again.` (unchanged) | stays waiting |
| The file is not usable, the request is marked `stagedInDb`, and the database cannot be asked right now (an error, or no answer within 15 seconds) | `Nothing was added: the waiting rows of this container could not be read right now (<reason>). Tap ✅ Approve again in a minute, from 🛂 Approvals.` (new) | stays waiting; the next tap reads it |

### What the uploader is told when the database did not take the rows

Only when the bot has a database and the save failed, the "Submitted" card
gains one line:

`⚠️ The database did not take the waiting rows: they are on the bot's disk
only. Approve before any restart.`

With no database configured at all (a test bench) the card is unchanged.

## 3. Rules

- **Fail closed, as before.** A copy that does not hash to the request's
  fingerprint is never written to the stock sheet, whichever place it came
  from.
- **The database never blocks an upload.** If Postgres is down at Submit,
  the upload goes through with the file alone, as it always did, and the
  uploader is told (line above).
- **The database is never waited on without an end.** Every call the
  staged-rows service makes has a time limit of 15 seconds
  (`stagedRows.DB_WAIT_MS`). A database that accepts the connection and
  then says nothing cannot hold a Submit, or an Approve, which runs under
  the one bulk-receive lock. At Submit a silent database counts as "did
  not take the rows" (the uploader is told); at Approve as "could not be
  read right now".
- **"Tap again" only for rows that are there.** A request is told to tap
  again only when it is marked `stagedInDb`. A request without the mark is
  still looked up (a save that answered late is found and used), but when
  the database cannot be asked it gets the old "re-upload" answer, never
  an advice to wait for rows that are nowhere.
- **One row per file.** The table is keyed by the fingerprint, so the same
  file sent twice is one row; sending it again refreshes its age.
- **A working copy, never a record.** It is removed when the container lands
  and swept after 30 days otherwise. It is left out of the offsite backup
  (`offsiteBackup.EXCLUDED_TABLES`): the packing list itself is the record,
  and the owner holds it.
- **A rejected request keeps its rows until the sweep.** Two requests for the
  same file share one row, so removing it at a rejection could strand the
  other. The file on disk was never removed at a rejection either.

## 4. Storage

Migration **008** (`008_staged_uploads`), run at boot by `src/db/migrations.js`:

```sql
CREATE TABLE IF NOT EXISTS staged_uploads (
  sha256      TEXT PRIMARY KEY,
  row_count   INTEGER NOT NULL DEFAULT 0,
  payload     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staged_uploads_created_idx ON staged_uploads (created_at);
```

A container of 730 bales (4,363 rows) is about 0.7 MB of text. No sheet, no
Settings key, no action code.

The number is 008 because the two before it are spoken for: 006 is
reserved for the four WhatsApp tables (WA-1, asked and not yet approved),
and 007 is Photo Work (PWK-1), which went live on 04-Dec-2026 while this
was being built. The steps are applied by name, each once, so a number
that is skipped does no harm.

## 5. Code

| File | Change |
|---|---|
| `src/repositories/stagedUploadsRepository.js` (new) | `save` · `load` · `remove` · `prune`; a quiet no-op without Postgres; a database error is thrown to the caller |
| `src/services/stagedRows.js` (new) | `stage(rows)` (file + database) · `read(aj)` (file, then database, each checked against the fingerprint) · `drop(aj)` · `failureMessage(res)`; every database call bounded by `DB_WAIT_MS` |
| `src/flows/bulkReceiveFlow.js` | Submit stages through `stagedRows.stage`; the mark `stagedInDb` on the request; the one warning line |
| `src/services/inventoryService.js` | the `bulk_receive_goods` executor reads through `stagedRows.read` and removes through `stagedRows.drop` |
| `src/db/migrations.js` | migration 008 |
| `src/services/offsiteBackup.js` | `staged_uploads` in `EXCLUDED_TABLES` |

## 6. Not done

- A request raised **before** this change has no database copy. If the bot
  restarts while such a request waits, it is answered as before.
- The other things a restart loses are small and were left: the uploader's
  own session (the request is already raised), and the one-hour memory that
  makes an older card of a submitted upload answer `✅ This upload was
  submitted` (after a restart such a card answers that its session ended).
- No screen lists the waiting copies. `staged_uploads` can be read through
  the agent data door if it is ever needed.

## 7. Live check (owner)

1. Upload a small test packing list of more than 400 rows to a test label,
   ✅ Submit, and do **not** approve.
2. Ask for a deploy (or wait for one).
3. Have the second admin tap ✅ Approve. The container lands; nobody is
   asked to send the file again.
4. Reject or return the test stock as usual.

## 8. Review, 04-Dec-2026

An independent review of this change found no way to lose or double a
container, and two small faults, both closed the same day:

1. No database call had a time limit, so a database that hung could hold a
   Submit, or an Approve under the bulk-receive lock. Every call is now
   bounded (rule above).
2. A request with no copy in the database (raised before this change, or
   one the database did not take) was told "tap again in a minute" when the
   database could not be asked, for ever if the table was missing. It now
   gets the "re-upload" answer; the request's own mark decides.

Checked and found sound: the rows are removed only after the stock write is
confirmed in the sheet, or inside the request's own finish path, which does
not need them; a failed or partial write keeps them; two requests for one
file cannot strand each other; the fingerprint survives the file and the
database byte for byte; with no database nothing differs from before.

