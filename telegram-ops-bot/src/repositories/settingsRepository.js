/**
 * Data access for Settings sheet (key-value for risk thresholds, etc.).
 * Columns: Key | Value | UpdatedAt
 * Used by Admin page and Risk Engine.
 */

const sheets = require('./sheetsClient');
const { runExclusive } = require('../utils/asyncMutex');
const logger = require('../utils/logger');
// CUR-2 — the env seeds ONE default below (INVOICE_RATE_MULTIPLIER). No
// require cycle: config/index.js requires only fs/path, never a repository.
const config = require('../config');

const SHEET = 'Settings';
const HEADERS = ['Key', 'Value', 'UpdatedAt'];

const DEFAULTS = {
  // CUR-2 (owner, 09-Sep-2026) — global rate multiplier for the CUSTOMER
  // COPY of a sale invoice: the entered (variable-1) rate × this factor
  // fills every dependent figure on the document, bare (no symbol). Blank,
  // 0 or 1 = none: the invoice prints the entered figures unconverted. The
  // sheet's internal figures (lines_json, subtotal, total, ledger) are NEVER
  // multiplied — only the rendered document is. The factor in force is
  // frozen on the Invoices row at issue (rate_multiplier), so editing this
  // cell later never changes an issued invoice. Boot value comes from the
  // env INVOICE_RATE_MULTIPLIER; a sheet row of the same key overrides.
  INVOICE_RATE_MULTIPLIER: (config && config.invoiceRateMultiplier) || '',
  // CUR-2 release B (owner, 09-Sep-2026, Q3 "as recommended") — ask the
  // approving admin for the customer-copy multiplier as Step 5 of the sale
  // wizard on every sale approval (1, default). 0 skips the step: the wizard
  // finishes as before and the invoice takes INVOICE_RATE_MULTIPLIER above
  // (the Settings-fulfilled path — the enrichment key stays absent). One
  // cell, live in <=30 s, no deploy: DUAL-1a made sales single-admin because
  // approval latency was blocking live sales, so an extra tap must be
  // switchable from the sheet.
  INVOICE_MULTIPLIER_ASK: 1,
  // BKD-1 (owner, 13-Aug-2026) — how far back the SALE date calendars reach
  // (Sell Bale + the Kano than sale). Raised from the hardcoded 90 so Abdul
  // can backfill Kano sales from before May; sheet row overrides, no deploy.
  SALE_CALENDAR_MAX_DAYS_BACK: 180,
  RISK_THRESHOLD: 300,
  LOW_STOCK_THRESHOLD: 100,
  // PAY-1 (owner, 14-Aug-2026) — the naira line above which a payment
  // request is BADGED as large. It changes no approval today: every
  // financial action is dual-admin regardless ("all dual for now"). It
  // exists so big money is unmissable on the cards, and so the gate can
  // be switched on from the sheet at scaling without a deploy.
  PAYMENT_THRESHOLD_NGN: 50000,
  // VRF-1 — OCR bill-vs-request check on documented sale approvals
  // (skips snap-sourced requests). 0 switches it off, no deploy.
  PDF_VERIFY_ENABLED: 1,
  // VRF-5 — above this share of flagged bales (differ + missing, over the
  // bales checked) the sale card drops its per-line ✅ / 🔴 marks and says
  // so on the check line (owner: clutter).
  BILL_MARKS_OFF_ABOVE_PCT: 75,
  // EXT-1 — customer-facing OTP ledger (WhatsApp/SMS/app). Master switch
  // + the hard daily ceiling on PAID message sends (money-leak guard).
  EXT_LEDGER_ENABLED: 1,
  EXT_OTP_DAILY_CAP: 200,
  // TV-1 — CSV of warehouse names whose stock listings show than counts
  // instead of bale counts. Override via a Settings sheet row of the same
  // key; an empty value disables the behavior everywhere. TV-9
  // (23-Nov-2026): a store's AVAILABLE stock on the supply-request store
  // screen, Check Stock and the Stock-by-shade card ignores it — closed
  // bales print as B, opened bales as t, in every store.
  THAN_VISIBILITY_WAREHOUSES: 'Kano office',
  // SJ-1 — stale-flow janitor grace periods (minutes from last activity
  // before an abandoned flow's hanging message is tombstoned). Generous
  // defaults because field connectivity is inconsistent; tune via
  // Settings sheet rows of the same keys, no deploy needed.
  FLOW_CLEANUP_MINUTES: 30,
  FLOW_CLEANUP_MINUTES_HEAVY: 60,
  // MNU-1 (owner, 17-Aug-2026) — menu anchor tracking: edit the live menu in
  // place while it is probably still on screen, re-anchor it to the bottom
  // once it probably is not. Ships DARK: 0 is exactly today's behaviour, so
  // deploying changes nothing and enabling is one cell (<=30s, no deploy).
  // The default is the safe legacy path on purpose — a Sheets read failure
  // falls back to DEFAULTS, so the toggle's own failure mode is "off".
  MENU_ANCHOR_ENABLED: 0,
  // SJ-3 (owner 31-Jul) — stale flow cards are DELETED from the chat after
  // the grace period (business data must not linger); 0 reverts to the
  // tombstone edit. Approval cards + attachments are never touched.
  FLOW_CLEANUP_DELETE: 1,
  // CUS-1 — master switch on the SINGLE customer-creation door (CRM ➕ Add
  // Customer). Set 0 during the typo cleanup to freeze creation entirely,
  // no deploy. Every other path is search-and-tap only, permanently.
  CUSTOMER_CREATION_ENABLED: 1,
  // ATT-V2 — minutes between admin DMs about attendance failing to save.
  // These failures are systemic (Sheets down, quota spent), so every
  // employee marking that morning fails at once; without a cooldown the
  // owner gets twenty identical DMs and learns to ignore them. Suppressed
  // failures are counted and reported on the next alert. 0 = alert every time.
  ATTENDANCE_ALERT_COOLDOWN_MIN: 15,
  // SEN-1 — daily read-only cross-sheet consistency checks (Data Health).
  // SENTINEL_HOUR is the Lagos hour of the run; 0 on ENABLED switches the
  // schedule and the DM reports off entirely (the 🩺 tile still works).
  SENTINEL_ENABLED: 1,
  SENTINEL_HOUR: 20,
  // BKP-2 (19-Nov-2026) — the offsite backup: the workbook as an .xlsx and
  // the database records, sent over Telegram once a day. HOUR is the Lagos
  // hour of the run (the first tick at or after it; a bot that was down
  // catches up).
  // BKP-4 (owner, 19-Nov-2026: "disable this function entirely for any other
  // admin and give it a switch inside the sheet itself") — ENABLED is THE
  // switch and it is OFF unless the cell says 1: no daily backup, none on
  // demand. IDS names who may hold a backup: two or more admin ids, typed
  // by the owner; BLANK = NOBODY (it no longer means "every admin"). An id
  // that is not an admin (an employee, a group, a channel) receives nothing.
  OFFSITE_BACKUP_ENABLED: 0,
  OFFSITE_BACKUP_HOUR: 2,
  OFFSITE_BACKUP_IDS: '',
  // PWK-1 (owner, 04-Dec-2026) — 📷 Photo Work. ENABLED 0 = no admin card
  // and no reminders (the tile still shows the list); ADMIN_CARD 0 = the
  // admins' daily card is not sent; ADMIN_HOUR = its Lagos hour; reminders
  // go out from FROM_HOUR to TO_HOUR (Lagos) on DAYS (first three letters).
  PHOTO_WORK_ENABLED: 1,
  PHOTO_WORK_ADMIN_CARD: 1,
  PHOTO_WORK_ADMIN_HOUR: 9,
  PHOTO_WORK_FROM_HOUR: 8,
  PHOTO_WORK_TO_HOUR: 18,
  PHOTO_WORK_DAYS: 'Mon,Tue,Wed,Thu,Fri,Sat',
  // DRV-1 — the Drive folder (id or link) 📥 Photos from Drive reads; blank = not set yet.
  CATALOG_PHOTO_DRIVE_FOLDER: '',
  // APX-2 — minutes within which two IDENTICAL requests from the same person
  // are treated as one double-tapped Submit rather than two real requests.
  // Only ever flags a card, never rejects. Widen it if submissions are slow
  // to arrive; an identical repeat order outside the window is never flagged.
  DUPLICATE_WINDOW_MINUTES: 10,
  // DEC-1 — how many days of DECIDED requests the 🛂 Approvals inbox keeps
  // in its ✅❌ Decided group (0 = every decided row ever, capped in-flow).
  // The ApprovalQueue sheet keeps the rows regardless; this is display only.
  APPROVALS_DECIDED_DAYS: 7,
  // APR-1 — hours between pending-approval reminder cards (0 disables).
  // Covers approvals queued outside the bot process too (Drive imports).
  APPROVAL_REMINDER_HOURS: 6,
  // TRF-20 (4/8) — days an open transfer may wait on its holder before every
  // admin is told as well (the holder's own card re-sends hourly regardless,
  // on the APPROVAL_REMINDER_HOURS cadence). 0 = the holder only.
  TRANSFER_STALE_DAYS: 3,
  // TRF-22 (owner, 07-Oct-2026) — 1 = every receipt the receiver reports waits
  // for one admin's ✅ before the bales flip to available; 0 = the receipt
  // applies at once, as before (an emergency valve, not a feature).
  TRANSFER_RECEIPT_REVIEW: 1,
  // TRF-25 (owner, 12-Dec-2026) — 1 = the 🚚 Transfer Stock tile asks "Who is
  // it for?" (a customer, or stock for the store) and, for a customer, the
  // expected supply date; 0 = the tile's steps as before (an emergency
  // valve). Transfers that already carry a customer or a date keep their
  // lines and their late notice either way.
  TRANSFER_PURPOSE_STEPS: 1,
  // TRF-25 — more reasons for the "Who is it for?" screen, one per line (or
  // `;` between them). Each becomes a chip beside "Store stock". Blank = the
  // two built-in reasons only.
  TRANSFER_REASONS: '',
  // TRF-25 — how many days ahead the expected supply date may be picked.
  TRANSFER_EXPECTED_MAX_DAYS: 60,
  // TRF-26 (owner, 19-Dec-2026) — 1 = a transfer counts and moves complete
  // bales and loose thans (`4B + 19t`); 0 = the doors and the warehouse
  // person's picker count and move whole bale numbers as before. A transfer
  // that already carries loose thans is always drawn and dispatched the new
  // way. On since build step 4 (the picker and the receipt screens exist): a
  // blank cell and a failed read mean on.
  TRANSFER_LOOSE_THANS: 1,
  // APG-1 (owner, 10-Nov-2026) — hours between two 🔔 Remind approvers
  // taps on ONE request ("increase the reminder hours from 4 to a day").
  // The requester's push re-sends the same card to the admins who have not
  // signed; it never raises anything new. 0 switches the button off.
  REQUEST_NUDGE_HOURS: 24,
  // APG-1 — 1 = a door refuses a request whose twin is already open (by the
  // type's rule in approvalRegistry; payments: same account + same amount);
  // 0 = nothing is refused, admin cards keep their ⚠️ Possible duplicate
  // line. An emergency valve, live within the settings cache, no deploy.
  APPROVAL_TWIN_GUARD: 1,
  // APG-1 — seconds within which the SAME person raising the SAME request
  // again is treated as a double tap: the second tap is handed the first
  // one's request, and no second row or admin card is made. 0 = off.
  APPROVAL_DOUBLE_TAP_SECONDS: 20,
  // APR-OLD (owner, 19-Dec-2026) — a waiting request this many days old (or
  // older) asks the admin "approve anyway?" before its ✅ Approve is taken:
  // the card says what it is, who raised it and when. 0 = never ask. An
  // empty cell is the default; so is a cell that is not a number.
  APPROVAL_OLD_DAYS: 14,
  // AUD-P1 (owner, 28 / 29 / 30-Dec-2026) — the audit's final step: when a
  // store is 100% reconciled, the person who counted is asked for ONE PDF
  // with the pictures of the goods in the store (BUSINESS_RULES 29).
  //   AUDIT_FINAL_PDF             1 = on; 0 = the audit as it was before.
  //   AUDIT_PDF_EVERY_DAYS        7 = each store is asked once a week, from
  //                               the day it was last asked; 0 = at every
  //                               return to 100% with a new count. A cell
  //                               that is not a number is 7.
  //   AUDIT_PDF_REMINDER_HOUR     the Lagos hour of the morning check (9).
  //   AUDIT_PDF_FRESH_DAYS        a store never asked before is asked only
  //                               when its newest count is at most this old.
  //   AUDIT_PDF_TELL_ADMINS_DAYS  days a PDF may stay unsent before every
  //                               admin is told (0 = never).
  AUDIT_FINAL_PDF: 1,
  AUDIT_PDF_EVERY_DAYS: 7,
  AUDIT_PDF_REMINDER_HOUR: 9,
  AUDIT_PDF_FRESH_DAYS: 14,
  AUDIT_PDF_TELL_ADMINS_DAYS: 3,
  // MNU-2 (owner, 24-Dec-2026) — the main menu's personal row: how many of
  // the person's own most-opened tiles are drawn UNDER the fixed grid. 2 =
  // one row of two (the default), 1 = one tile, 0 = no row. An empty cell is
  // the default. The grid itself never changes (BUSINESS_RULES 15).
  MENU_PERSONAL_TILES: 2,
  // TAG-1 — 🏪 Tag a Shop: 1 = the tile takes tags; 0 = it takes nothing.
  SHOP_TAG_ENABLED: 1,
  // TAG-1 — metres within which another tag of the same customer is named as near.
  SHOP_TAG_NEAR_M: 50,
  // TAG-1 — a position the phone gives as less exact than this many metres is called rough.
  SHOP_TAG_ROUGH_M: 100,
  // TAG-1 — days a saved tag that was never sent is kept before it is deleted.
  SHOP_TAG_DRAFT_DAYS: 14,
  // TAG-1 — days a rejected or removed tag stays on the ShopTags snapshot tab.
  SHOP_TAG_DECIDED_DAYS: 30,
  // TAG-1 — the Lagos hour of the morning line about saved tags that are not sent.
  SHOP_TAG_REMINDER_HOUR: 9,
  // PRC-2 (owner, 16-Nov-2026) — hours a request ASKED of one named admin
  // (💵 Payment Received → "Who should approve it?") waits on that admin
  // alone, with no signature, before reminders and 🔔 Remind approvers go
  // to every admin. 0 = never widen by time (the first signature still does).
  ASKED_ADMIN_WIDEN_HOURS: 4,
  // CUS-4 (owner's Go, 17-Nov-2026) — 1 = a typed customer line (name,
  // phone number and town, with or without `Customer` in front) opens the
  // ➕ Add Contact confirm card filled in; 0 = it is not read, as before
  // 17-Nov-2026. Nothing is saved by the line either way: Submit and the
  // admin's approval are unchanged.
  TYPED_CUSTOMER_LINE: 1,
  // ACA-1 (owner, 27-Nov-2026: "a toggle for admin to add customer through
  // one admin approval or 2 admin … default to 1 admin for now") — how many
  // admins stand behind a NEW CUSTOMER. 1 = one admin is enough (an
  // employee's request: one admin approves; an admin's own entry: that
  // admin approves it). 2 = two admins (an employee's request: two
  // different admins; an admin's own entry: one other admin; the admin's
  // ⚡ Quick Add is closed). Read by services/customerApprovals.js.
  ADD_CUSTOMER_APPROVALS: 1,
  // WH-R1 (owner, 20-Dec-2026) — the warehouses taken out of new work, by name, comma-separated (; or a
  // new line read too), compared by services/warehouseRegistry.key. Blank = nothing removed. Written only
  // by the remove_warehouse / restore_warehouse executors; clearing it by hand undoes every removal.
  WAREHOUSES_REMOVED: '',
  // TXT-1 (owner, 01-Nov-2026) — may the AI read a typed sentence for the
  // sheet? 0 = never: the three local script lines (sell / return /
  // transfer) or the chips card, OpenAI is not called; `reads` = the AI
  // may answer a question but never drive a write; 1 = the old behaviour.
  AI_TEXT_PARSER: 0,
  // PAY-2 §2 H — hours after an approval (or the last finance card /
  // reminder) before an approved-but-unpaid payment re-sends the finance
  // card to the finance seat. 0 disables the nudge.
  PAYMENT_FINANCE_REMINDER_HOURS: 4,
  // PAY-6 (owner, 11-Nov-2026) — the COMPANY accounts a payment may be paid
  // from, by name: `BANK — ACCOUNT NAME` entries separated by `;`, a new
  // line or a comma. The admin who gives the last approval on a payment
  // picks one (two or more listed), or the only one is stamped (one
  // listed). Blank = the entries of BANK_LIST that name an account
  // (`ZENITH — BLACK PANTHER`); none there either = no paying account is
  // asked for or shown, as before PAY-6. `0` / `off` / `none` / `-` = off
  // (no paying account, BANK_LIST not consulted).
  PAYMENT_SOURCE_ACCOUNTS: '',
  // MORN-1 — 09:15 admin morning digest (owner, 17-Jul-2026). Time is
  // HH:MM Nigeria local; category toggles editable in-bot (⏰ Morning
  // Digest tile). Launch state: customer notes ON, everything else OFF.
  DIGEST_ENABLED: 1,
  DIGEST_TIME: '10:00',
  DIGEST_TIMEZONE: 'Africa/Lagos',
  // MORN-2 — minutes after DIGEST_TIME within which a late (re)start still
  // sends the digest. Not a new knob: morningDigest.tick has always read it
  // with this same 120; it is listed here so an empty cell reads as the
  // default like every other numeric key (it used to read 0).
  DIGEST_CATCHUP_MINUTES: 120,
  // EXP-1 (owner, 08-Aug-2026) — 🌇 evening office-expense report to the
  // finance team (admins for now) + the nothing-filed reminder to the
  // office. Time is HH:MM in DIGEST_TIMEZONE; catch-up window mirrors the
  // morning digest (a late redeploy never reports at midnight).
  EXPENSE_REPORT_ENABLED: 1,
  EXPENSE_REPORT_TIME: '20:00',
  EXPENSE_REPORT_CATCHUP_MINUTES: 120,
  DIGEST_NOTES_DAYS: 7,
  DIGEST_CUSTOMER_NOTES: 1,
  DIGEST_FOLLOWUPS: 0,
  DIGEST_APPROVALS: 0,
  DIGEST_TASKS: 0,
  DIGEST_SAMPLES: 0,
  DIGEST_ORDERS: 0,
  // ATT-C3 (owner 19-Jul): attendance section ON from day one — the 10:00
  // digest is the after-deadline "who is missing" check.
  DIGEST_ATTENDANCE: 1,
  // ATT-C3 master switch for the 09:00 employee nudge DM.
  ATTENDANCE_REMINDER_ENABLED: 1,
  // ATT-N1 (owner 26-Oct-2026): who is told the moment an employee marks
  // attendance. Blank = every admin in the Railway ADMIN_IDS pool (through
  // the 🔔 Notifications feed, per-admin switchable). A CSV of Telegram ids
  // = only those people — the owner's future "holder of this responsibility".
  ATTENDANCE_NOTIFY_IDS: '',
  // ATT-R1 (owner 28-Oct-2026) — chase the missing. The consequence sentence
  // on every chase card (blank = the default below); AUTO = 1 starts a chase
  // for everyone missing at the deadline on working days without an admin
  // tap (off at launch, owner's ruling); EVERY_MIN = the automatic interval.
  // A manual chase picks 30 or 60 on screen; every chase ends at
  // ATTENDANCE_CUTOFF_TIME.
  ATTENDANCE_CHASE_TEXT: '',
  ATTENDANCE_CHASE_AUTO: 0,
  ATTENDANCE_CHASE_EVERY_MIN: 30,
  // SNAP-3 spend guard: max metered vision (OCR) calls per day.
  OCR_DAILY_CAP: 100,
  // TRM-1 (owner, 27-Aug-2026) — automatic task reminders. Master switch
  // (0 silences every task nudge in one cell, no deploy) and the cadence
  // in hours between nudges for ONE armed task. Arming is still per task
  // behind dual-admin approval; this only decides how often an armed task
  // speaks, and the sweep never sends twice in one Lagos day regardless.
  TASK_REMINDER_ENABLED: 1,
  TASK_REMINDER_HOURS: 24,
  // TSK-V3 (owner, 26-Aug-2026) — days a task may sit waiting on the worker
  // (assigned / awaiting final OK) before the Team Tasks list flags it ⚠️
  // stalled instead of 📨 waiting. Strictly greater-than: day 7 is still 📨.
  TASK_STALL_DAYS: 7,
  // SHR-1 — tracked catalogue share links. Master switch hides the 📤 Share
  // button on catalog cards when 0. SHARE_PAGE_BASE_URL is where minted
  // links point (the website's /d page, e.g. https://atfactoryprice.com);
  // empty = the bot's own BASE_URL, which serves the same page at /d/<token>.
  SHARE_LINKS_ENABLED: 1,
  SHARE_PAGE_BASE_URL: '',
  // SHP-1 — per-shade garment photos. 0 = every shade tap behaves exactly
  // as before SHP-1 (no photo morph, no 🔍 chip); the upload door stays.
  SHADE_PHOTOS_ENABLED: 1,
  // SHP-1 — largest picture the native-resolution stamp will decode, in
  // megapixels. A raster is decoded whole (≈4 bytes/pixel) on the single
  // bot instance, so this is a memory ceiling, not a quality one: 40 MP is
  // above any phone's normal output. Bigger files are refused with the size.
  SHADE_PHOTO_MAX_MP: 40,
  // EDB-1 — 1 = an edit cannot be sent for approval without the label
  // photo (rule 3: image → operator → approval). 0 = photo optional.
  EDIT_BALE_PHOTO_REQUIRED: 1,
  // APX-3d/3e — hours a RECEIVED (✅) transfer stays in the inbox list.
  // 0 = keep forever (owner 31-Jul: nothing visible may vanish until a
  // complete backup regime exists — see BKP-1). Set e.g. 48 via a
  // Settings row once backups are live; the queue-sheet rows themselves
  // are permanent either way.
  TRANSFER_RECEIVED_HOURS: 0,
  // TRF-9b — minutes an on-demand dispatch/receipt doc view may sit in the
  // chat before the backstop deletes it (navigation taps sweep it sooner).
  // 0 disables the timer; navigation sweeps still apply.
  DOC_VIEW_MINUTES: 15,
  // TRF-25 — a transfer draft now holds several lines, a customer and a date.
  FLOW_CLEANUP_HEAVY_TYPES: 'supply_req_flow,grn_flow,bulk_receive_flow,photo_receive_flow,bundle_sale_flow,order_flow,receipt_flow,landed_cost_flow,po_new_flow,transfer_flow',
  // BKP-1 — automated daily snapshot of the master sheet into the backup
  // Drive folder. Hour is UTC (1 = 02:00 Lagos); copies older than the
  // retention window are trashed (recoverable for 30 more days).
  // BKP-1c (10-Jul-2026) — DISABLED by owner request: the service account
  // has no Drive storage, so the job can only fail and DM admins daily.
  // Re-enable by adding a Settings sheet row SHEET_BACKUP_ENABLED=1 (no
  // deploy needed) once the Apps Script backup (checklist Task 1) — or a
  // storage-capable upload path — is in place.
  SHEET_BACKUP_ENABLED: 0,
  SHEET_BACKUP_HOUR_UTC: 1,
  SHEET_BACKUP_RETENTION_DAYS: 14,
};

// An EMPTY value cell. Number('') is 0, so a key row with nothing in its
// value cell used to read as the number 0: every default-ON switch went
// OFF, every numeric knob read 0, and a string / list key was handed the
// id or name `0`. The rule, for every key:
//   - the in-code default above is a NUMBER → the cell is "not set": the
//     row reads as if it were missing and the default stands (a 0 typed in
//     the cell is still a 0);
//   - any other key (a string or list default, or no default here at all)
//     → the EMPTY STRING, never 0. Its consumer then does what its own
//     code intends for empty: its own default, or "nobody" / "none"
//     (BANK_LIST blank = no banks, THAN_VISIBILITY_WAREHOUSES blank = off
//     everywhere, ATTENDANCE_NOTIFY_IDS blank = the admin pool).
// BLANK_IS_A_VALUE names the keys whose blank is a value of its own even
// though their default may be a number: INVOICE_RATE_MULTIPLIER blank = no
// multiplier, never the env default (CUR-2).
// test/unit/repositories/settingsBlankCells.test.js classifies every key.
const BLANK_IS_A_VALUE = new Set(['INVOICE_RATE_MULTIPLIER']);

/** What an empty value cell on `key` reads as. */
function blankValue(key) {
  return typeof DEFAULTS[key] === 'number' && !BLANK_IS_A_VALUE.has(key) ? DEFAULTS[key] : '';
}

let _headerReady = false;

async function ensureHeader() {
  // Bootstrapping the header only matters once per process — schemaMapper
  // already creates every sheet + header at startup. Without this guard each
  // append/write paid an extra read (and, where ensureHeader also calls
  // getSheetNames, a whole-spreadsheet metadata call) first.
  if (_headerReady) return;
  const rows = await sheets.readRange(SHEET, 'A1:C1');
  if (!rows.length || rows[0].length < 3) {
    await sheets.updateRange(SHEET, 'A1:C1', [HEADERS]);
  }
  _headerReady = true;
}

// P6 — Settings is consulted on nearly every action (risk thresholds,
// display toggles, cleanup grace…) yet only changes when a human edits
// the sheet. 30s TTL; set() invalidates so in-bot changes apply at once,
// manual sheet edits show within 30s (same trade-off as the Users cache).
const CACHE_TTL_MS = 30 * 1000;
let _cache = null;
let _cacheTs = 0;

function invalidateCache() {
  _cache = null;
  _cacheTs = 0;
}

/**
 * The Settings map, read through the same 30 s cache as getAll(), but a
 * sheet read that FAILS throws instead of answering the in-code DEFAULTS.
 * For a caller that must tell "could not be read" from "not configured"
 * (PAY-6: the paying-account list — a payment is never approved without
 * the account choice just because Sheets refused a read). Same style as
 * paymentAccountsRepository.getAllStrict.
 */
async function getAllStrict() {
  const now = Date.now();
  if (_cache && now - _cacheTs < CACHE_TTL_MS) return { ..._cache };
  return readFresh();
}

/** No cache; throws when the sheet cannot be read; refreshes the cache. FIX-SETLIST / WH-R1. */
async function readFresh() {
  const rows = await sheets.readRange(SHEET, 'A2:C');
  const map = { ...DEFAULTS };
  rows.forEach((r) => {
    const k = (r[0] || '').toString().trim();
    let v = (r[1] || '').toString().trim();
    // set() writes values with a leading apostrophe (text-quote) so Sheets
    // never number-formats them. FORMATTED_VALUE reads don't return the
    // apostrophe in production, but strip ONE defensively: it self-heals any
    // historical cell where a literal apostrophe landed, and test fakes echo
    // writes verbatim. Number() coercion happens AFTER the strip.
    if (v.startsWith("'")) v = v.slice(1);
    // An empty cell is never the number 0 — see blankValue (last row
    // still wins: an empty last row resets an earlier duplicate's value).
    if (k && v.trim() === '') { map[k] = blankValue(k); return; }
    if (k) map[k] = isNaN(Number(v)) ? v : Number(v);
  });
  _cache = map;
  _cacheTs = Date.now();
  return { ...map };
}

async function getAll() {
  const now = Date.now();
  if (_cache && now - _cacheTs < CACHE_TTL_MS) return { ..._cache };
  try {
    return await readFresh();
  } catch (e) {
    // Errors are NOT cached — next caller retries the sheet.
    // Log it: silently reverting to in-code DEFAULTS means every owner-set
    // toggle (thresholds, THAN_VISIBILITY_WAREHOUSES, backup + cleanup
    // switches) quietly changes behaviour with nothing to notice.
    logger.warn(`settingsRepository.getAll failed — using in-code DEFAULTS: ${e.message}`);
    return { ...DEFAULTS };
  }
}

async function set(key, value) {
  // Serialized: two concurrent first-writes of the same key would otherwise
  // both miss the row search and both append, leaving duplicate key rows.
  return runExclusive('settings:set', async () => {
    await ensureHeader();
    const rows = await sheets.readRange(SHEET, 'A2:C');
    // Write the LAST matching row, mirroring getAll's last-row-wins forEach.
    // Previously findIndex targeted the FIRST match, so with duplicate key
    // rows the write and the read hit different rows and reads froze on the
    // stale duplicate.
    let idx = -1;
    rows.forEach((r, i) => {
      if ((r[0] || '').toString().trim() === key) idx = i;
    });
    const updatedAt = new Date().toISOString();
    // Leading apostrophe: USER_ENTERED strips it and stores literal text, so
    // Sheets can never number-format the value (a 10-digit telegram id was
    // being stored as 6,172,817,425 and read back CSV-fragmented).
    const valueStr = "'" + String(value);
    if (idx >= 0) {
      const rowIndex = idx + 2;
      await sheets.updateRange(SHEET, `B${rowIndex}:C${rowIndex}`, [[valueStr, updatedAt]]);
    } else {
      await sheets.appendRows(SHEET, [[key, valueStr, updatedAt]]);
    }
    invalidateCache();
    // Return the UNQUOTED value — the apostrophe is a storage detail only.
    return { key, value: isNaN(Number(value)) ? value : Number(value), updatedAt };
  });
}

/**
 * BKP-4 — make a switch VISIBLE: add the key's row to the Settings sheet
 * when the sheet has none. An existing row — whatever its value, an empty
 * cell included — is never touched: the sheet's owner decides it.
 * @returns {Promise<boolean>} true = the row was added
 */
async function ensureRow(key, value) {
  return runExclusive('settings:set', async () => {
    await ensureHeader();
    const rows = await sheets.readRange(SHEET, 'A2:A');
    if (rows.some((r) => (r[0] || '').toString().trim() === key)) return false;
    await sheets.appendRows(SHEET, [[key, "'" + String(value), new Date().toISOString()]]);
    invalidateCache();
    return true;
  });
}

module.exports = { getAll, getAllStrict, getAllFresh: readFresh, set, ensureRow, invalidateCache, ensureHeader, DEFAULTS };
