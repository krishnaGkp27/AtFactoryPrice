'use strict';

/**
 * src/flows/approvalsInboxFlow.js — APX-1 🛂 Approvals Inbox.
 *
 * Owner request (26-Jul-2026): before this, a pending approval could only be
 * reached from the DM card pushed when it was queued, the APR-1 reminder
 * re-send, or a flat text block in the morning digest that showed the newest
 * 10 of 50 and carried no buttons. Miss the card and the request was
 * effectively unreachable — hence a 50-deep backlog with 40 items invisible.
 *
 * This is a triage surface: pending requests grouped BY CONCERN, newest
 * first, each opening the same approval card the admin would have received
 * by DM, with ✅ Approve / ❌ Reject on it.
 *
 *   1. pick_category  — categories with counts + the age of the oldest item
 *                       (the age badge stays OLDEST so staleness is visible)
 *   2. pick_item      — that category's requests, NEWEST first (owner
 *                       31-Jul-2026, reversing the APX-1 oldest-first
 *                       choice: fresh requests are the ones being waited on)
 *   3. view_item      — the full card + Approve / Reject
 *
 * DELEGATION, NOT REIMPLEMENTATION. Approve/Reject do NOT contain approval
 * logic: they rebuild the standard `approve:<id>` / `reject:<id>` callback
 * and hand it to approvalEvents.handleApprovalCallback, so the self-approval
 * block (SEC-P1 H1), the super-admin gate (USR-C3b), dual-admin counting
 * (DUAL-1) and every executor branch behave exactly as they do from a DM
 * card. Nothing in risk/evaluate.js, approvalEvents.js or inventoryService
 * is modified by this feature.
 *
 * TRANSFERS ARE NOT APPROVALS. Staged Transfer Stock requests sit in the
 * same ApprovalQueue sheet with action `transfer_stock`, but
 * executeApprovedAction has no branch for them — tapping Approve returns
 * "Unknown action type." They are shown in their own group and routed to
 * the transfer card (dispatch / receive) instead of getting Approve buttons.
 *
 * Admin-only: managers cannot approve anything, so a read-only queue would
 * be noise.
 *
 * Callback namespace `abx:*`:
 *   abx:close            end the flow → menu
 *   abx:back             step back one level
 *   abx:cat:<key>        open a category
 *   abx:loc:<location>   LOC-1 — narrow sales to one city ('__all__' = every)
 *   abx:pg:<n>           page within a category
 *   abx:i:<idx>          open one request (index into session._items)
 *   abx:ok:<requestId>   → delegates to approve:<requestId> (APC-1: the id
 *   abx:no:<requestId>     rides the chip — a stale list can't misfire;
 *                          legacy numeric payloads resolve via the snapshot)
 *   abx:trf:<idx>        open a transfer's own card
 *   abx:cat:decided      DEC-1 — the ✅❌ Decided record group (approved and
 *                        rejected rows from the same sheet, read-only)
 */

const sessionStore = require('../utils/sessionStore');
const { LAGOS_TZ } = require('../utils/dates');
const fmtDate = require('../utils/formatDate');
const { makeRenderer, rowsFor, mdEscape } = require('../utils/flowKit');
const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const approvalCards = require('../services/approvalCards');
const settingsRepository = require('../repositories/settingsRepository');
const { duplicateIndex } = require('../utils/duplicateApprovals');
const locationService = require('../services/locationService');
const config = require('../config');
const logger = require('../utils/logger');

const SESSION_TYPE = 'approvals_inbox_flow';
const { closeRow, backRow } = rowsFor('abx');
const render = makeRenderer();

const ITEMS_PER_PAGE = 8;
/** Items older than this land in the 🧹 Stale group as well as their own. */
const STALE_DAYS = 14;
// DEC-1 — most decided rows a single Decided list will carry (the sheet
// keeps every row; this bounds the screen, and the count says when it bit).
const DECIDED_MAX = 60;

/**
 * Approval actions grouped by business concern. Order here is the order the
 * categories render in. `dual` marks groups whose actions need two admins
 * (DUAL_ADMIN_ACTIONS in src/risk/evaluate.js) — surfaced so an admin knows
 * their tap may not be the last one.
 */
const CATEGORIES = [
  { key: 'sales', label: '💰 Sales', actions: ['sell_than', 'sell_package', 'sell_batch', 'sell_mixed', 'sell', 'sale_bundle', 'supply_request'] },
  { key: 'crm', label: '👤 Customers & contacts', actions: ['add_customer', 'add_contact', 'add_contact_link', 'update_contact_info'] },
  { key: 'intake', label: '📦 Stock intake', actions: ['receive_goods', 'bulk_receive_goods', 'add', 'add_stock', 'edit_bale', 'switch_bales', 'move_bale_sales'], dual: true },
  { key: 'finance', label: '💵 Finance', actions: ['record_payment', 'update_price', 'finalize_landed_cost', 'record_office_expense', 'add_bank', 'remove_bank', 'confirm_bank_reconciliation', 'set_forex_rate'], dual: true },
  // PAY-2 §2 G — money LEAVING the office gets its own group: the payment
  // request and the payee-account door it depends on, both dual-admin.
  { key: 'payments', label: '💳 Payments', actions: ['request_payment', 'register_payment_account'], dual: true },
  // RET-4 — `return_thans` (the multi-than return card) belongs here, not in
  // ❓ Other, and it is dual-admin like the rest of the family.
  { key: 'returns', label: '↩️ Returns & reversals', actions: ['return_than', 'return_package', 'return_thans', 'return_bundle', 'revert_sale_bundle'], dual: true },
  { key: 'people', label: '👥 People & access', actions: ['add_user', 'deactivate_user', 'promote_admin'], dual: true },
  // AUD-D2 — a store's audit report unit sits with the other store settings.
  { key: 'warehouse', label: '🏭 Warehouse & labels', actions: ['add_warehouse', 'rename_warehouse', 'remove_warehouse', 'restore_warehouse', 'set_unit_display', 'set_design_category', 'set_audit_unit'], dual: true },
  // CAT-E1 — a catalogue entry sits with the other catalogue requests.
  { key: 'samples', label: '🧪 Samples & marketing', actions: ['give_sample', 'catalog_loan', 'catalog_return', 'catalog_entry', 'register_marketer', 'design_asset_upload'] },
  // TRM-1 — arming a task's automatic reminders is a reminder-config
  // decision; without this it fell into ❓ Other, where the dual-admin
  // badge the category carries is not shown either.
  { key: 'config', label: '⚙️ Config & messaging', actions: ['set_reminder_config', 'notify_wholesaler', 'broadcast_wholesalers', 'task_reminder_enable'], dual: true },
  // BKP-3 — releasing the company's data is its own concern, never ❓ Other.
  { key: 'data', label: '💾 Company data', actions: ['release_backup'], dual: true },
];

/**
 * Rows that live in the queue but are NOT approve/reject decisions — the
 * staged Transfer Stock flow parks its requests here while waiting on a
 * dispatcher or receiver. Legacy transfer_* rows are retired and refuse at
 * execution, so they belong in the same group rather than looking approvable.
 */
const TRANSFER_ACTIONS = ['transfer_stock', 'transfer_than', 'transfer_package', 'transfer_batch'];

const ACTION_CATEGORY = new Map();
for (const c of CATEGORIES) for (const a of c.actions) ACTION_CATEGORY.set(a, c.key);

/** Category key for a queue row; unmapped actions fall into 'other'. */
function categoryOf(item) {
  const action = (item && item.actionJSON && item.actionJSON.action) || '';
  if (TRANSFER_ACTIONS.includes(action)) return 'transfers';
  return ACTION_CATEGORY.get(action) || 'other';
}

/** Whole days since an ISO timestamp; 0 when unparseable. */
function ageDays(createdAt) {
  const ms = Date.parse(createdAt || '');
  if (!isFinite(ms)) return 0;
  return Math.max(0, Math.floor((Date.now() - ms) / 86400000));
}

/** 🟢 fresh · 🟠 getting old · 🔴 needs clearing. */
/** VRF-5 — "5m ago" · "2h ago" · "3d ago" for a stored ISO instant. */
function agoLabel(iso) {
  const ms = Date.now() - Date.parse(iso || '');
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function ageDot(days) {
  if (days >= 7) return '🔴';
  if (days >= 3) return '🟠';
  return '🟢';
}

function ageLabel(days) {
  if (days <= 0) return 'today';
  return `${days}d`;
}

/**
 * LBL-1 — "sale_bundle" → "sale bale", via the shared owner-vocabulary map
 * in approvalCards (the internal code stays; only the words change).
 */
function actionLabel(item) {
  const a = (item && item.actionJSON && item.actionJSON.action) || 'unknown';
  return approvalCards.actionLabel(a);
}

/**
 * TRM-1 REVIEW FIX (27-Aug-2026) — approvalCards is contractually a PLAIN
 * TEXT producer ("PLAIN TEXT ONLY", its module header), and every other
 * consumer honours that: the DM path MarkdownV2-escapes the summary, the web
 * API serves JSON. This file alone dropped raw card text into a Markdown
 * render, so ONE stray `_`, `*`, `[` or backtick in any free-text field —
 * a bank name, a supplier, a customer, and now a task title — made
 * editMessageText AND the sendMessage fallback both fail with "can't parse
 * entities". The tap cleared the spinner and the card simply never opened:
 * an approval that could not be granted or refused from the inbox.
 *
 * Escaping at the consumer fixes every action at once and cannot
 * double-escape, because no other consumer renders this text as Markdown.
 */
function escCard(card) {
  return mdEscape(String(card || ''));
}

function shortDate(createdAt) {
  const ms = Date.parse(createdAt || '');
  if (!isFinite(ms)) return '—';
  // TIME-1 — createdAt is a stored UTC instant; without a timeZone this
  // printed the server's calendar day on the chip.
  return new Date(ms).toLocaleDateString('en-GB', {
    timeZone: LAGOS_TZ, day: '2-digit', month: 'short',
  });
}

/**
 * Duplicate-clustering window in minutes — a business knob, so it lives in
 * the Settings sheet (owner-editable, no deploy) with an in-code default.
 * @returns {Promise<number>}
 */
async function duplicateWindowMinutes() {
  const fallback = settingsRepository.DEFAULTS.DUPLICATE_WINDOW_MINUTES;
  try {
    const v = Number((await settingsRepository.getAll()).DUPLICATE_WINDOW_MINUTES);
    return isFinite(v) && v > 0 ? v : fallback;
  } catch (_) {
    return fallback; // getAll already falls back to DEFAULTS; belt and braces
  }
}

/**
 * One queue read plus the duplicate index derived from it.
 *
 * Both come from the SAME snapshot on purpose: computing the ⧉ badges from a
 * second read could decorate a list against a queue that changed in between,
 * showing a badge on a row whose twin had just been rejected.
 *
 * @returns {Promise<{pending: Array<object>, dupIdx: Map<string, Array<object>>}>}
 */
async function loadQueue() {
  const pending = await approvalQueueRepository.getAllPending();
  return { pending, dupIdx: duplicateIndex(pending, await duplicateWindowMinutes()) };
}

/**
 * APX-3d/3e: transfers whose receipt landed in Inventory stay visible,
 * marked ✅ — completion is seen without drilling down. confirmReceipt is
 * what flips the bales' warehouse AND resolves the queue row to approved,
 * so status=approved IS the "inventory really changed" signal.
 *
 * Retention (owner 31-Jul): greens NEVER leave the list by default
 * (TRANSFER_RECEIVED_HOURS = 0) — nothing visible may vanish until a
 * complete backup regime exists. A Settings row restores a window
 * (e.g. 48) once backups are live. Queue-sheet rows are permanent
 * either way — this only governs the inbox display.
 */
async function recentReceivedTransfers() {
  try {
    const settings = await settingsRepository.getAll().catch(() => ({}));
    const hours = Number(settings.TRANSFER_RECEIVED_HOURS ?? 0);
    const cutoff = hours > 0 ? Date.now() - hours * 3600 * 1000 : null;
    return (await loadResolved())
      .filter((r) => TRANSFER_ACTIONS.includes(String((r.actionJSON || {}).action || ''))
        && String(r.status || '').toLowerCase() === 'approved'
        && (cutoff === null || (r.resolvedAt && new Date(r.resolvedAt).getTime() >= cutoff)))
      .sort((a, b) => String(b.resolvedAt).localeCompare(String(a.resolvedAt)));
  } catch (_) { return []; } // best-effort: greens are informational
}

/**
 * DEC-1 (owner, 14-Sep-2026: "If it is rejected can you show me the queue
 * or the inboxes which holds the rejected request?").
 *
 * A decided request left every screen the moment it was decided: the inbox
 * lists pending rows only, and the web approvals table the same. The row
 * itself is permanent on the ApprovalQueue sheet — it simply had no door.
 *
 * The resolved read is shared with the transfers group (which already
 * reads the same range on every render) behind a short TTL, so opening the
 * inbox costs ONE resolved read instead of two. 15s is deliberately short:
 * an admin who has just rejected something expects to find it immediately.
 */
const RESOLVED_TTL_MS = 15 * 1000;
let _resolvedCache = { at: 0, rows: null };

async function loadResolved() {
  const now = Date.now();
  if (_resolvedCache.rows && now - _resolvedCache.at < RESOLVED_TTL_MS) return _resolvedCache.rows;
  const rows = await approvalQueueRepository.getResolved();
  _resolvedCache = { at: now, rows };
  return rows;
}

/**
 * Retention window for the Decided group, in days. A business knob, so it
 * lives in the Settings sheet with an in-code default (0 = every decided
 * row ever, capped by DECIDED_MAX).
 * @returns {Promise<number>}
 */
async function decidedDays() {
  const fallback = Number(settingsRepository.DEFAULTS.APPROVALS_DECIDED_DAYS);
  try {
    const v = Number((await settingsRepository.getAll()).APPROVALS_DECIDED_DAYS);
    return isFinite(v) && v >= 0 ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

/** When a row was decided — resolvedAt, falling back to createdAt. */
function decidedAt(r) {
  return (r && (r.resolvedAt || r.createdAt)) || '';
}

/**
 * Decided rows (approved OR rejected), newest decision first, inside the
 * retention window and capped. Best-effort: a read failure hides the group
 * rather than breaking the inbox.
 * @returns {Promise<Array<object>>}
 */
async function recentDecided() {
  try {
    const days = await decidedDays();
    const cutoff = days > 0 ? Date.now() - days * 86400000 : null;
    return (await loadResolved())
      .filter((r) => {
        const st = String(r.status || '').toLowerCase();
        if (st !== 'approved' && st !== 'rejected') return false;
        if (cutoff === null) return true;
        const ms = Date.parse(decidedAt(r));
        // An undated decision is kept: losing it entirely is worse than
        // showing it out of window.
        return !isFinite(ms) || ms >= cutoff;
      })
      .sort((a, b) => String(decidedAt(b)).localeCompare(String(decidedAt(a))))
      .slice(0, DECIDED_MAX);
  } catch (e) {
    logger.warn(`approvalsInbox: decided read failed: ${e.message}`);
    return [];
  }
}

/**
 * TAG-1 — the row for waiting shop tags, or null when none waits (hidden at
 * zero, like every group) or the feature is off. The count never holds the
 * home screen (two seconds at most) and a count that cannot be asked draws
 * the row without a number, so an outage never hides waiting tags.
 */
async function shopTagRow() {
  try {
    const shopTags = require('../services/shopTags');
    if ((await shopTags.enabled()) === false) return null; // switched off: its button could only refuse
    const n = await shopTags.waitingCountWithin(2000);
    if (n === 0) return null;
    return { text: n === null ? '🏪 Shop tags' : `🏪 Shop tags (${n})`, callback_data: 'tgs:wl' };
  } catch (_) {
    return null;
  }
}

/** DEC-1 — the category chip, shared by the normal and empty-queue screens. */
function decidedChipRow(decided) {
  const ok = decided.filter((r) => String(r.status).toLowerCase() === 'approved').length;
  return {
    text: `✅❌ Decided — ${decided.length} (${ok} ✅ · ${decided.length - ok} ❌)`,
    callback_data: 'abx:cat:decided',
  };
}

/* ───────────────────────────── entry ───────────────────────────── */

/**
 * Open the inbox on its category list.
 * @param {object} bot @param {number|string} chatId
 * @param {string} userId @param {number|null} messageId anchor to edit
 */
async function start(bot, chatId, userId, messageId = null) {
  // DEC-1 — opening the inbox always reads fresh: the TTL below exists to
  // collapse the category→list→back taps of ONE visit into a single read,
  // never to serve a stale screen to an admin who just came back.
  _resolvedCache = { at: 0, rows: null };
  if (!config.access.adminIds.includes(String(userId))) {
    try { await bot.sendMessage(chatId, '🛂 Approvals are admin-only.'); } catch (_) { /* ignore */ }
    return;
  }
  sessionStore.set(userId, {
    type: SESSION_TYPE,
    step: 'pick_category',
    flowMessageId: messageId || null,
    startedAt: new Date().toISOString(),
    ttlMs: 20 * 60 * 1000, // triage takes a while — generous clock
    category: '', page: 0,
    _items: [],
  });
  await renderCategories(bot, chatId, userId);
}

/* ─────────────────────── level 1: categories ─────────────────────── */

async function renderCategories(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;

  let pending;
  let dupIdx;
  try {
    ({ pending, dupIdx } = await loadQueue());
  } catch (e) {
    logger.warn(`approvalsInbox: queue read failed: ${e.message}`);
    await render(bot, chatId, userId,
      '🛂 *Approvals*\n\n⚠️ Could not read the approval queue just now — try again in a moment.',
      [[{ text: '🔁 Try again', callback_data: 'abx:back' }], closeRow()]);
    return;
  }

  if (!pending.length) {
    // DEC-1 — a clear queue is exactly when an admin comes looking for what
    // they already decided ("I rejected it — where did it go?"). The record
    // group has to survive this early return, or it is invisible precisely
    // when it is the only thing left to show.
    const decidedNow = await recentDecided();
    const rowsNow = [];
    // TAG-1 — shop tags wait in their own place, not on the queue: their row
    // has to show here too, or an empty queue would hide them.
    const tagsNow = await shopTagRow();
    if (tagsNow) rowsNow.push([tagsNow]);
    if (decidedNow.length) rowsNow.push([decidedChipRow(decidedNow)]);
    rowsNow.push([{ text: '🏠 Menu', callback_data: 'act:__back__' }]);
    await render(bot, chatId, userId,
      `🛂 *Approvals*\n\n✅ _${tagsNow ? 'No request is waiting.' : 'Queue is clear — nothing waiting.'}_${tagsNow
        ? `\n🏪 _${/\(\d+\)/.test(tagsNow.text) ? 'Shop tags wait for approval below.' : 'Shop tags could not be counted just now.'}_` : ''}${decidedNow.length
        ? `\n\n_${decidedNow.length} recent decision${decidedNow.length === 1 ? '' : 's'} below._` : ''}`,
      rowsNow);
    return;
  }

  const byCat = new Map();
  for (const p of pending) {
    const k = categoryOf(p);
    if (!byCat.has(k)) byCat.set(k, []);
    byCat.get(k).push(p);
  }

  session.step = 'pick_category';
  session.page = 0;
  sessionStore.set(userId, session);

  const rows = [];
  for (const c of CATEGORIES) {
    const items = byCat.get(c.key);
    if (!items || !items.length) continue;
    const oldest = Math.max(...items.map((i) => ageDays(i.createdAt)));
    const dual = c.dual ? ' ⚠️' : '';
    rows.push([{
      text: `${c.label} — ${items.length}${dual} ${ageDot(oldest)}${ageLabel(oldest)}`,
      callback_data: `abx:cat:${c.key}`,
    }]);
  }
  // Anything unmapped still has to be reachable, or it would be invisible.
  const other = byCat.get('other');
  if (other && other.length) {
    const oldest = Math.max(...other.map((i) => ageDays(i.createdAt)));
    rows.push([{ text: `❓ Other — ${other.length} ${ageDot(oldest)}${ageLabel(oldest)}`, callback_data: 'abx:cat:other' }]);
  }
  const transfers = byCat.get('transfers') || [];
  // APX-3b/3d: the chip tells the STAGE mix at a glance — five identical
  // trucks hid which transfers actually needed a hand; ✅ received (48h)
  // rides along so completion shows without drilling.
  const received = await recentReceivedTransfers();
  if (transfers.length || received.length) {
    const inTransit = transfers.filter((t) => (t.actionJSON || {}).stage === 'in_transit').length;
    // TRF-18 — a parked package is the ADMIN's move; lumping it into the red
    // "waiting for dispatch" count hid the one stage that is waiting on YOU.
    const adminReview = transfers.filter((t) => (t.actionJSON || {}).stage === 'admin_review').length;
    const waiting = transfers.length - inTransit - adminReview;
    const mix = [adminReview ? `${adminReview} 🛂` : '', waiting ? `${waiting} 🔴` : '',
      inTransit ? `${inTransit} 🟡` : '',
      received.length ? `${received.length} 🟢` : ''].filter(Boolean).join(' · ');
    rows.push([{ text: `🚚 Transfers — ${transfers.length + received.length}${mix ? ` (${mix})` : ''}`, callback_data: 'abx:cat:transfers' }]);
  }
  // APX-2 — same request queued more than once (a double-tapped Submit).
  // Flagged, never auto-actioned: approving four copies of one sale would
  // sell the stock four times.
  // Count GROUPS, not flagged rows — "3 duplicates" must mean three things
  // queued twice, not one thing queued three times.
  const dupGroups = new Set(dupIdx.values()).size;
  if (dupGroups) {
    rows.push([{ text: `⧉ Possible duplicates — ${dupGroups}`, callback_data: 'abx:cat:dupes' }]);
  }
  const stale = pending.filter((p) => ageDays(p.createdAt) >= STALE_DAYS);
  if (stale.length) {
    rows.push([{ text: `🧹 Stale (>${STALE_DAYS}d) — ${stale.length}`, callback_data: 'abx:cat:stale' }]);
  }
  // TAG-1 — 🏪 shop tags that wait for an admin: a row of its own (they are
  // approved in 🏪 Tag a Shop's own screens, not as queue requests).
  const tagsRow = await shopTagRow();
  if (tagsRow) rows.push([tagsRow]);
  // DEC-1 — the decisions themselves. Last in the list on purpose: this is
  // the record, not the work. Hidden at zero like every other group — with
  // nothing decided in the window there is nothing to come looking for.
  const decided = await recentDecided();
  if (decided.length) rows.push([decidedChipRow(decided)]);
  rows.push(closeRow());
  rows.push([{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]);

  await render(bot, chatId, userId,
    `🛂 *Approvals — ${pending.length} pending*\n_Newest first inside each group._`,
    rows);
}

/**
 * Human title for a category key. The pseudo-categories (stale, dupes,
 * transfers, other) are not in CATEGORIES, so every screen that shows a
 * heading has to go through here — otherwise one of them renders as the bare
 * lowercase key.
 *
 * @param {string} key
 * @returns {string}
 */
function titleFor(key) {
  if (key === 'decided') return '✅❌ Decided';
  if (key === 'stale') return `🧹 Stale (>${STALE_DAYS}d)`;
  if (key === 'dupes') return '⧉ Possible duplicates';
  if (key === 'transfers') return '🚚 Transfers';
  if (key === 'other') return '❓ Other';
  const meta = CATEGORIES.find((c) => c.key === key);
  return meta ? meta.label : key;
}

/* ────────────── level 2a: location (LOC-1, sales only) ────────────── */

/**
 * LOC-1 (owner, 14-Aug-2026) — "add chips before this step to select the
 * location since we are adding multiple locations now."
 *
 * Sales now span cities: Lagos (warehouses + the Lagos office store) and
 * Kano (the Kano office store today, warehouses later). The inbox gains one
 * level between the category and the list, driven by the Locations register
 * — so adding a place is a sheet row, never a deploy.
 *
 * Shown ONLY when there is a real choice: a single location (today, until
 * Lagos sales arrive) skips straight to the list, so the extra tap appears
 * exactly when it starts earning its place. Unregistered places collect
 * under one Unassigned chip — visible work, never hidden rows.
 */
async function renderLocations(bot, chatId, userId, items) {
  const session = sessionStore.get(userId);
  if (!session) return false;

  let groups;
  let places;
  try {
    places = await locationService.allPlaces();
    groups = await locationService.listLocations();
  } catch (e) {
    logger.warn(`approvalsInbox: location register read failed, skipping the picker: ${e.message}`);
    return false; // the register is an ANNOTATION — never a gate
  }

  const counted = groups
    .map((g) => ({
      ...g,
      n: items.filter((it) => {
        const { place } = saleWarehouses(it.actionJSON || {});
        return locationService.placeIsIn(place, g.location, places);
      }).length,
    }))
    .filter((g) => g.n > 0);

  // Nothing to choose between → no extra tap.
  if (counted.length <= 1) return false;

  session.step = 'pick_location';
  sessionStore.set(userId, session);
  const rows = counted.map((g) => ([{
    text: `${g.location === locationService.UNASSIGNED ? '❓' : '🏙'} ${g.label} — ${g.n}`,
    callback_data: `abx:loc:${encodeURIComponent(g.location)}`,
  }]));
  rows.push([{ text: '🗂 All locations', callback_data: 'abx:loc:__all__' }]);
  rows.push(backRow('⬅ Categories'));
  rows.push(closeRow());
  await render(bot, chatId, userId,
    `${titleFor(session.category)} — *${items.length}* pending\n\nWhere?`, rows);
  return true;
}

/* ───────────────────────── level 2: items ───────────────────────── */

/**
 * Pending rows for the session's current category, newest first.
 * Pure — the caller supplies the snapshot so one read serves the whole render.
 *
 * @param {object} session
 * @param {Array<object>} pending
 * @param {Map<string, Array<object>>} dupIdx
 * @returns {Array<object>}
 */
function itemsForCategory(session, pending, dupIdx) {
  let list;
  if (session.category === 'stale') {
    list = pending.filter((p) => ageDays(p.createdAt) >= STALE_DAYS);
  } else if (session.category === 'dupes') {
    list = pending.filter((p) => dupIdx.has(String(p.requestId)));
  } else {
    list = pending.filter((p) => categoryOf(p) === session.category);
  }
  // LOC-1 — a chosen location narrows the list to that city's places
  // (warehouses AND stores). `_places` is the snapshot the picker resolved
  // from, so paging never re-reads the register.
  if (session.location && session.location !== '__all__') {
    list = list.filter((p) => locationService.placeIsIn(
      saleWarehouses(p.actionJSON || {}).place, session.location, session._places || []));
  }
  // Newest first (owner 31-Jul-2026) — recent requests are the ones a
  // requester is actively waiting on; the 🔴 age badges keep stale items
  // findable further down (and the Stale group still collects 3d+).
  return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * APX-6 (owner 01-Aug, replaces the APX-3c DSP/RCV mnemonics): colour dot
 * IS the stage, position IS the date — the list runs newest → oldest so
 * words and date tokens are noise:
 *   🔴 IDU▸KAN ·3B        requested, waiting for dispatch
 *   🟡 LAG▸KAN ·3B, 5T    in transit, waiting to be received
 *   🟢 LAG▸KAN ·2B, 4T    received — inventory really moved
 * ·NB = whole bales, NT = LOOSE thans travelling as their own cargo
 * (owner 01-Aug: NOT the thans packed inside the bales). Telegram buttons
 * cannot be tinted — the dot emoji is the tint.
 */
/**
 * LOC-1 / SLC-1 — the place a SALE request ships from. sale_bundle carries
 * per-item warehouses (TRF-INT4), the single-bale doors carry one. Mixed
 * stores on one request are rare but real: the first is used for grouping
 * and the chip says so.
 * @returns {{place:string, mixed:boolean}}
 */
function saleWarehouses(aj) {
  // VRF-2 moved the body to locationService so the bill check and this
  // screen read a request's origin the same way, from one definition.
  const { place, mixed } = locationService.placesInAction(aj);
  return { place, mixed };
}

/**
 * SLC-1 — the GOODS on a sale request, in the house B/t grammar, straight
 * from the queued actionJSON (no Inventory read: this renders 8 chips a
 * page and must stay cheap).
 *   bales  = whole-bale items · thans = than items · yards = queued total
 */
function saleGoods(aj) {
  let bales = 0;
  let thans = 0;
  const items = Array.isArray(aj && aj.items) ? aj.items : [];
  // SELL-T3e — a bale loaded whole counts ONCE as a bale, its thans never.
  const whole = new Set((Array.isArray(aj && aj.wholeBales) ? aj.wholeBales : []).map(String));
  const wholeSeen = new Set();
  for (const it of items) {
    if (!it) continue;
    const pkg = String(it.packageNo ?? '');
    if (it.type === 'than' && whole.has(pkg)) {
      if (!wholeSeen.has(pkg)) { wholeSeen.add(pkg); bales += 1; }
    } else if (it.type === 'than') thans += 1;
    else bales += 1;
  }
  if (!items.length && aj) {
    // sell_package / sell_than shapes carry one item inline.
    if (aj.thanNo) thans += 1;
    else if (aj.packageNo) bales += 1;
  }
  const yards = Math.round(Number(aj && aj.totalYards) || Number(aj && aj.yards) || 0);
  return { bales, thans, yards };
}

/**
 * SLC-1 (owner, 14-Aug-2026) — the sales chip.
 *
 * "Take reference from the indicators shown for transfer… since I can
 * already see the list newest first, the colour indicator doesn't make
 * sense." The age traffic-light and the created-date both restated the sort
 * order, and "sale bale" repeated down all 45 rows. Following the transfer
 * rule — the icon tells STATE, never age — a chip is now the STORE, the
 * GOODS and WHO, and an icon appears only when something is unusual:
 *
 *   KAN · 3T · 90yd — Abdul            an ordinary sale
 *   ⏪ 12-Feb · KAN · 2T — Abdul       backfill: the SALE date is what matters
 *   ⚠️ KAN · 2B — Abdul                stock already gone (APF-2)
 *   ⧉ IDU · 1B · 55yd — Abdul          possible duplicate (APX-2)
 *   KAN · 4T · 120yd — Abdul · ⏳4d    quietly stale: age shows only at 3d+
 */
function saleChipLabel(it, who, { gone, dup } = {}) {
  const aj = it.actionJSON || {};
  const { place, mixed } = saleWarehouses(aj);
  const { bales, thans, yards } = saleGoods(aj);
  const marks = [];
  if (dup) marks.push('⧉');
  if (gone) marks.push('⚠️');
  if (aj.backdated) marks.push('⏪');
  const parts = [];
  // A backfilled sale is filed under the day it HAPPENED, not the day it
  // was typed — that date is the fact the approver is judging.
  if (aj.backdated && aj.salesDate) parts.push(fmtDate.short(aj.salesDate));
  parts.push(mixed ? 'MIXED' : (whCode(place) === '???' ? '—' : whCode(place)));
  const qty = [bales ? `${bales}B` : '', thans ? `${thans}T` : ''].filter(Boolean).join(', ');
  if (qty) parts.push(qty);
  if (yards) parts.push(`${yards}yd`);
  const days = ageDays(it.createdAt);
  const tail = days >= 3 ? ` · ⏳${days}d` : '';
  const head = marks.length ? `${marks.join('')} ` : '';
  return `${head}${parts.join(' · ')} — ${who}${tail}`;
}

function whCode(w) {
  const letters = String(w || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  return letters.slice(0, 3) || '???';
}

// APX-4b — shared ref logic; legacy UUID transfers fall back to R-XXXX
// instead of splattering the raw UUID across a chip.
const shortTransferId = approvalCards.shortTransferRef;



// TRF-20 (3/8) — the one row every surface draws (services/transferRow):
// date · dot · route · quantity, the owner's shape of 22-Sep-2026.
function transferChipLabel(it) { return require('../services/transferRow').label(it); }

/**
 * DEC-1 — outcome dot. A transfer's 'approved' means RECEIVED (the receiver
 * flips the row), never "an admin approved it", so it gets its own mark
 * rather than borrowing the approval tick.
 */
function decidedChip(it) {
  const approved = String(it.status || '').toLowerCase() === 'approved';
  if (TRANSFER_ACTIONS.includes(String((it.actionJSON || {}).action || ''))) {
    return approved ? '🚚✅' : '🚚❌';
  }
  return approved ? '✅' : '❌';
}

/** DEC-1 — never let a cap read as "that is all there was". */
function decidedCapNote(items) {
  return items.length >= DECIDED_MAX
    ? `\n_Showing the newest ${DECIDED_MAX} — older decisions live on the ApprovalQueue sheet._`
    : '';
}

async function renderItems(bot, chatId, userId, opts = {}) {
  const session = sessionStore.get(userId);
  if (!session) return;
  let pending;
  let dupIdx;
  try {
    ({ pending, dupIdx } = await loadQueue());
  } catch (e) {
    logger.warn(`approvalsInbox: queue read failed: ${e.message}`);
    await render(bot, chatId, userId,
      '🛂 *Approvals*\n\n⚠️ Could not read the approval queue just now — try again in a moment.',
      [[{ text: '🔁 Try again', callback_data: 'abx:back' }], closeRow()]);
    return;
  }

  let items = session.category === 'decided'
    ? await recentDecided()
    : itemsForCategory(session, pending, dupIdx);
  // APX-6 (owner 01-Aug) — ONE strict newest→oldest timeline across open
  // and received transfers: the chip carries no date, so position is the
  // only recency signal and must never lie.
  if (session.category === 'transfers') {
    items = items.concat(await recentReceivedTransfers());
    const ts = (r) => new Date(r.createdAt || r.resolvedAt || 0).getTime() || 0;
    items.sort((a, b) => ts(b) - ts(a));
  }
  session._items = items;
  // LOC-1 — sales get the location level first, unless the admin just
  // chose one (or there is only one to choose).
  if (session.category === 'sales' && !opts.skipLocationPicker && !session.location) {
    try {
      session._places = await locationService.allPlaces();
      sessionStore.set(userId, session);
    } catch (_) { session._places = []; }
    const shown = await renderLocations(bot, chatId, userId, items);
    if (shown) return;
  }

  session.step = 'pick_item';
  sessionStore.set(userId, session);

  const title = titleFor(session.category)
    + (session.location && session.location !== '__all__'
      ? ` · ${session.location === locationService.UNASSIGNED
        ? locationService.UNASSIGNED_LABEL : session.location}`
      : '');

  // FIX-INBOX — declared BEFORE the empty-list branch that reads it. It sat
  // below, so every tap that landed on an empty list (the last request of a
  // group just decided, a group another admin emptied) threw a ReferenceError
  // and drew nothing.
  const isTransfers = session.category === 'transfers';
  const isDecided = session.category === 'decided';

  if (!items.length) {
    // The knob sits OUTSIDE the italic: legacy Markdown nests nothing, so
    // inside `_…_` its own underscores closed the italic and were eaten.
    await render(bot, chatId, userId,
      isDecided
        ? `${title}\n\n_Nothing decided in this window. Every decision stays on the ApprovalQueue sheet — widen it with Settings_ \`APPROVALS_DECIDED_DAYS\`.`
        : `${title}\n\n✅ _Nothing left here._`,
      [backRow('⬅ Categories'), closeRow()]);
    return;
  }

  const pages = Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE));
  const page = Math.min(Math.max(0, session.page || 0), pages - 1);
  const slice = items.slice(page * ITEMS_PER_PAGE, (page + 1) * ITEMS_PER_PAGE);

  // Names, never raw Telegram ids (owner rule, 19-Jul — the digest and the
  // reminder sweep already do this). Resolved once per DISTINCT requester on
  // this page; resolveUserLabel keeps its own cache, so paging is cheap.
  const nameOf = new Map();
  for (const id of new Set(slice.map((it) => String(it.user || '')))) {
    if (!id) continue;
    try {
      nameOf.set(id, await approvalCards.resolveUserLabel(id, bot));
    } catch (_) {
      nameOf.set(id, id); // fall back to the id rather than losing the row
    }
  }

  // APF-2 (owner, 08-Aug-2026): a pending sale whose stock is already gone
  // is not a normal "waiting on you" row — the age dot (🔴 = 7d+) read as
  // "unprocessed" when the sale had in fact executed. Those rows carry ⚠️
  // instead, matching the transfer group's rule that the icon tells STATE.
  let goneByReq = new Set();
  // DEC-1 — the decoration only ever marks PENDING rows (the inner filter
  // says so), so a decided page must not pay for a whole-Inventory read to
  // build an empty set.
  if (!isDecided && slice.some((it) => require('../services/saleStockCheck').SALE_ACTIONS.includes(((it.actionJSON || {}).action) || ''))) {
    try {
      const { allItemsGone, SALE_ACTIONS } = require('../services/saleStockCheck');
      const inv = await require('../repositories/inventoryRepository').getAll();
      goneByReq = new Set(slice
        .filter((it) => SALE_ACTIONS.includes(((it.actionJSON || {}).action) || '')
          && String(it.status || 'pending').toLowerCase() === 'pending'
          && allItemsGone(it.actionJSON, inv))
        .map((it) => String(it.requestId)));
    } catch (e) {
      logger.warn(`approvalsInbox: stock-gone chips skipped: ${e.message}`);
    }
  }

  const isSales = session.category === 'sales';
  const rows = slice.map((it) => {
    const i = items.indexOf(it);
    const days = ageDays(it.createdAt);
    const who = nameOf.get(String(it.user || '')) || it.user || '—';
    const dupd = dupIdx.has(String(it.requestId));
    const gone = goneByReq.has(String(it.requestId));
    let label;
    // DEC-1 — the verdict IS the chip: outcome, decision date, what it was,
    // and who asked. Who DECIDED it is on the record card (column H), which
    // is one tap away and has room for a name.
    if (isDecided) label = `${decidedChip(it)} ${shortDate(decidedAt(it))} · ${actionLabel(it)} · ${who}`;
    else if (isTransfers) label = transferChipLabel(it);
    // SLC-1 — sales follow the transfer rule: store + goods + who, icons
    // only for exceptions. Every other category keeps its dated chip.
    else if (isSales) label = saleChipLabel(it, who, { gone, dup: dupd });
    else {
      label = `${dupd ? '⧉ ' : ''}${gone ? '⚠️' : ageDot(days)} ${shortDate(it.createdAt)} · ${actionLabel(it)} · ${who}`;
    }
    return [{ text: label.slice(0, 60), callback_data: `${isTransfers ? 'abx:trf' : 'abx:i'}:${i}` }];
  });
  if (pages > 1) {
    const nav = [];
    if (page > 0) nav.push({ text: '◀ Prev', callback_data: `abx:pg:${page - 1}` });
    nav.push({ text: `${page + 1}/${pages}`, callback_data: 'abx:noop' });
    if (page < pages - 1) nav.push({ text: 'Next ▶', callback_data: `abx:pg:${page + 1}` });
    rows.push(nav);
  }
  rows.push(backRow('⬅ Categories'));
  rows.push(closeRow());

  let note;
  if (isDecided) {
    note = '\n✅ approved · ❌ rejected · 🚚 transfer (✅ = received) — newest decision first'
      + `\n_Record only — nothing here can be approved or undone. Tap one to see who decided it._${decidedCapNote(items)}`;
  } else if (isTransfers) {
    // TRF-26 — a page with a transfer that carries loose thans says what `t` is.
    note = `\n${require('../services/transferRow').legendFor(slice)} — newest first\n_Not approvals — tap one to open its transfer card._`;
  } else if (isSales) {
    // SLC-1 — the legend names only what an icon MEANS; a bare chip is an
    // ordinary sale. Exceptions are listed only when the page has one.
    const marks = ['B bales · T thans'];
    if (slice.some((it) => (it.actionJSON || {}).backdated)) marks.push('⏪ backdated (sale date shown)');
    if (goneByReq.size) marks.push('⚠️ stock already gone — open it and use Mark as done / Reject');
    if (slice.some((it) => dupIdx.has(String(it.requestId)))) marks.push('⧉ possible duplicate');
    note = `\n${marks.join(' · ')} — newest first`;
  } else {
    note = `\n🟢 new · 🟠 3d+ · 🔴 7d+ waiting${goneByReq.size ? ' · ⚠️ stock already gone — open it and use Mark as done / Reject' : ''}`;
  }
  const headCount = isTransfers
    ? (() => {
      const done = items.filter((it) => String(it.status || '').toLowerCase() === 'approved').length;
      return `*${items.length - done}* open${done ? ` · ${done} 🟢` : ''}`;
    })()
    : isDecided
      ? `*${items.length}* decided`
      : `*${items.length}* pending`;
  await render(bot, chatId, userId, `${title} — ${headCount}${note}`, rows);
}

/* ───────────────────────── level 3: one item ───────────────────────── */

/**
 * The one attachment a request card can show on demand, whichever flow
 * attached it: the sales bill (SAB-1), the returned-goods photo (RET-4) or
 * the payment bill (PAY-2). `asPhoto` is the recorded kind — a picture sent
 * as a File carries a DOCUMENT file_id and needs the other sender.
 * @returns {{fileId:string, label:string, asPhoto:boolean}|null}
 */
function docPeek(aj) {
  return docPeeks(aj)[0] || null;
}

/**
 * FIX-EDBPHOTO — every attachment a request card can show, in chip order.
 * One chip per entry: entry 0 keeps `abx:doc:<idx>`, entry n ≥ 1 rides
 * `abx:doc:<idx>:<n>`. A list (not one) so a request carrying two pictures
 * (the EDB-3 bale switch: one label per bale) needs no second mechanism.
 * The four older attachments stay mutually exclusive, first one wins, so
 * every request that showed one chip still shows exactly that chip.
 * @returns {Array<{fileId:string, label:string, asPhoto:boolean}>}
 */
function docPeeks(aj) {
  if (!aj) return [];
  const out = [];
  if (aj.sale_doc_file_id) out.push({ fileId: aj.sale_doc_file_id, label: '📄 Sales bill', asPhoto: aj.sale_doc_type === 'photo' });
  else if (aj.return_photo_file_id) out.push({ fileId: aj.return_photo_file_id, label: '📎 Returned goods', asPhoto: aj.return_photo_type !== 'document' });
  else if (aj.bill_file_id) out.push({ fileId: aj.bill_file_id, label: '📄 Bill', asPhoto: aj.bill_file_type !== 'document' });
  // PRS-1 — a prospect's business card.
  else if (aj.card_file_id) out.push({ fileId: aj.card_file_id, label: '📇 Business card', asPhoto: aj.card_file_type !== 'document' });
  // EDB-1 — a bale edit's label picture (a photo, or an image sent as a File).
  if (aj.label_file_id) out.push({ fileId: aj.label_file_id, label: '📎 Label photo', asPhoto: aj.label_file_kind !== 'document' });
  // EDB-3 — a bale switch carries two pictures, one per bale: one chip each.
  if (aj.action === 'switch_bales') {
    for (const p of require('../services/baleSwitch').photosOf(aj)) out.push({ fileId: p.fileId, label: p.label, asPhoto: p.kind !== 'document' });
  }
  // EDB-4 — a sale correction carries one picture: the bale the sales were
  // entered on, still packed. Its card says "Photo below": the chip is it.
  if (aj.action === 'move_bale_sales') {
    for (const p of require('../services/baleSaleMove').photosOf(aj)) out.push({ fileId: p.fileId, label: p.label, asPhoto: p.kind !== 'document' });
  }
  return out;
}

/** FIX-EDBPHOTO — one chip per attachment: entry 0 keeps the plain callback. */
/** The peek kind of one `abx:doc:<idx>[:<n>]` tap: `doc` for the first attachment, `doc:<n>` for a later one. */
function docKindOf(data) {
  const n = parseInt(String(data).slice('abx:doc:'.length).split(':')[1], 10);
  return Number.isInteger(n) && n > 0 ? `doc:${n}` : 'doc';
}

function docPeekChips(aj, idx) {
  return docPeeks(aj).map((p, n) => ({ text: p.label, callback_data: n ? `abx:doc:${idx}:${n}` : `abx:doc:${idx}` }));
}

/**
 * PAY-2 §2 G — one line on a resolved payment's record saying where the
 * money stands, from the PaymentRequests row (names via approverStamp,
 * never raw ids). '' for every other action, and on any read failure.
 */
async function paymentStatusLine(live, bot) {
  const aj = (live && live.actionJSON) || {};
  if (aj.action !== 'request_payment') return '';
  // The finance seat who paid or declined is not an approver: the plain
  // name, as the Paid and Declined notices print the same person.
  const nameOf = async (id) => {
    try {
      return (await require('../services/approverStamp').labelFor({ actorId: id, bot, plain: true })) || String(id || '');
    } catch (_) { return String(id || ''); }
  };
  try {
    const pay = await require('../repositories/paymentRequestsRepository').findByApprovalRequestId(live.requestId);
    const queueStatus = String(live.status || '').toLowerCase();
    let line = '';
    if (queueStatus === 'rejected' || (pay && pay.status === 'rejected')) {
      // APR-NAME — a rejecter stored as a bare number is looked up again.
      line = `❌ Rejected by ${(await require('../services/approverStamp').displayLabel(live.approver, bot)) || 'admin'}`;
    } else if (!pay) {
      line = '';
    } else if (pay.status === 'done') {
      line = `💸 Paid by ${await nameOf(pay.done_by)}${pay.done_at ? ` · ${pay.done_at}` : ''}${pay.payment_id ? ` · ${pay.payment_id}` : ''}`;
    } else if (pay.status === 'declined') {
      line = `✖ Declined by ${await nameOf(pay.done_by)}${pay.decline_reason ? ` · ${pay.decline_reason}` : ''}`;
    } else if (pay.status === 'approved') {
      line = '🏦 With finance to pay';
    }
    // PAY-6 — where the money leaves from, on the two lines that are about
    // money leaving (never on a declined or rejected one).
    if (line && pay && pay.paid_from && (pay.status === 'done' || pay.status === 'approved')
      && queueStatus !== 'rejected') {
      line += ` · from ${pay.paid_from}`;
    }
    return line ? `\n${mdEscape(line)}` : '';
  } catch (e) {
    logger.warn(`approvalsInbox: payment status for ${live && live.requestId} unavailable: ${e.message}`);
    return '';
  }
}

async function renderItem(bot, chatId, userId, idx) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const item = (session._items || [])[idx];
  if (!item) { await renderItems(bot, chatId, userId); return; }

  session.step = 'view_item';
  session.itemIdx = idx;
  sessionStore.set(userId, session);

  // APF-1 — the list is a snapshot; the row may have resolved since (the
  // other admin, an older card, a race). Re-read LIVE before offering
  // Approve/Reject: a resolved request renders as a record, not a decision.
  let decidedStatus = '';
  try {
    const live = await approvalQueueRepository.getByRequestId(item.requestId);
    if (live && String(live.status || '').toLowerCase() !== 'pending') {
      const st = String(live.status).toLowerCase();
      // DEC-1 — a transfer's 'approved' means the receiver confirmed arrival: it is worded as received.
      decidedStatus = st === 'approved' && TRANSFER_ACTIONS.includes(String((live.actionJSON || {}).action || '')) ? 'received' : st;
      const when = live.resolvedAt ? ` · ${fmtDate(live.resolvedAt)}` : '';  // TIME-1
      let card = '';
      // FIX-INBOX — `decided`: a record lists what the request carried. Built
      // as a pending card it re-checked LIVE stock, so a completed sale's own
      // bales read "no available stock … Approve restarts it", and a rejected
      // supply request kept its "Waiting on …" line.
      try { card = await approvalCards.buildCardFromActionJSON(live.actionJSON, { decided: true }) || ''; } catch (_) { /* bare */ }
      // PAY-2 §2 G — an approved payment is not a paid one: the record says
      // where the money stands, read from the PaymentRequests row.
      const payLine = await paymentStatusLine(live, bot);
      const peekChips = docPeekChips(live.actionJSON || {}, idx);
      // DEC-1 — a record is only a record if it says WHO decided. Column H
      // (APR-1) carries the name; a transfer's 'approved' means the receiver
      // confirmed arrival, so it is worded as received, never as an approval.
      const isTransfer = TRANSFER_ACTIONS.includes(String((live.actionJSON || {}).action || ''));
      const verdict = st === 'approved' ? (isTransfer ? 'received' : 'approved') : st;
      // APR-NAME — a decider stored as a bare number (an admin with no Users
      // row, stamped before 19-Dec-2026) is looked up again for the record.
      const decider = live.approver ? await require('../services/approverStamp').displayLabel(live.approver, bot) : '';
      // The sentence is drawn in italics, and inside italics nothing can be
      // escaped: a name that holds an underscore (a Telegram name is chosen
      // by its holder) would end the italics early and Telegram would refuse
      // the whole record. `italic` prints such a sentence plain and escaped.
      const byWhom = decider ? ` by ${String(decider)}` : '';
      // REV-1 — an approved sale can be reverted from its own record: the
      // admin sees whether a revert is done, waiting, or can be asked for.
      const saleRevert = require('../services/saleRevert');
      let revertLine = '';
      const revertRows = [];
      if (saleRevert.eligible(live, userId)) {
        // A revert state that cannot be read costs the revert line and button, never the record itself.
        let rs = { state: 'unknown' };
        try { rs = await saleRevert.stateOf(live.requestId); } catch (e) { logger.warn(`approvalsInbox: revert state of ${live.requestId} unavailable: ${e.message}`); }
        if (rs.state === 'reverted') revertLine = `\n↩️ _This sale was reverted${rs.when ? ` · ${fmtDate(rs.when)}` : ''}._`;
        else if (rs.state === 'pending') revertLine = `\n↩️ _A revert is waiting for approval · ${approvalCards.shortRequestRef(rs.requestId)}._`;
        else if (rs.state === 'none') revertRows.push([{ text: '↩️ Revert this sale', callback_data: `abx:rev:${idx}` }]);
      }
      await render(bot, chatId, userId,
        `${escCard(card)}\n\n${st === 'approved' ? '✅' : '❌'} ${require('../services/transferPurpose').italic(`Already ${verdict}${byWhom}${when} — no action needed.`)}${payLine}${revertLine}`,
        [
          ...(peekChips.length ? [peekChips] : []),
          ...revertRows,
          backRow('⬅ Back to list'), closeRow(),
        ]);
      return;
    }
  } catch (e) {
    logger.warn(`approvalsInbox: live status re-check failed for ${item.requestId}: ${e.message}`);
    if (decidedStatus) {
      // The row IS decided and only its record could not be drawn (a card
      // Telegram refused): never the snapshot card with ✅ Approve / ❌ Reject
      // on a request that is closed.
      try {
        await render(bot, chatId, userId,
          `${decidedStatus === 'approved' || decidedStatus === 'received' ? '✅' : '❌'} _Already ${decidedStatus} — no action needed._\n_Its full record could not be shown here._`,
          [backRow('⬅ Back to list'), closeRow()]);
      } catch (e2) {
        logger.warn(`approvalsInbox: the short record of ${item.requestId} could not be shown either: ${e2.message}`);
      }
      return;
    }
    // Fall through to the snapshot card — the executor still refuses.
  }

  let who = String(item.user || '—');
  try { who = await approvalCards.resolveUserLabel(item.user, bot); } catch (_) { /* id fallback */ }

  let card = '';
  try {
    // CARD-6 — the footer below names the requester, so the card can leave
    // out a `🧑` salesperson line that would only repeat the same name.
    // PRC-2 — the row's age and requester let a payment asked of one admin
    // say "no answer for 5h — any admin may approve" once it has waited.
    card = await approvalCards.buildCardFromActionJSON(item.actionJSON, { requester: who, createdAt: item.createdAt, requesterId: item.user }) || '';
  } catch (e) {
    logger.warn(`approvalsInbox: card build failed for ${item.requestId}: ${e.message}`);
  }
  if (!card) card = `${actionLabel(item)} request`;

  const days = ageDays(item.createdAt);
  // DUAL-1: a first approval is recorded on actionJSON.approvals and the
  // request stays pending until a DIFFERENT admin gives the second.
  const prior = Array.isArray(item.actionJSON && item.actionJSON.approvals)
    ? item.actionJSON.approvals : [];
  // ACA-1 — a customer entry signed while the owner's switch said two
  // admins, and the switch now says one: the note would no longer be true.
  const noLongerDual = require('../services/customerApprovals').createsCustomer(item.actionJSON)
    && !require('../risk/evaluate').needsTwoAdmins(item.actionJSON);
  const dualNote = prior.length && !noLongerDual
    ? `\n\n⚠️ _1 of 2 approvals already given — a different admin must give the second._`
    : '';

  // APX-2 — the warning that matters most sits HERE, on the card being
  // approved: approving several copies of one sale would apply it several
  // times. Siblings are listed so the admin can go and reject the extras.
  // Read fresh rather than reusing the list's snapshot: by the time the admin
  // opens this card a sibling may already have been approved or rejected, and
  // a stale warning about a request that is no longer pending is worse than
  // none. Only rows still PENDING can be double-applied.
  let dupNote = '';
  try {
    const { dupIdx } = await loadQueue();
    const group = dupIdx.get(String(item.requestId));
    if (group && group.length > 1) {
      const others = group.filter((g) => String(g.requestId) !== String(item.requestId));
      dupNote = `\n\n⧉ *${group.length} identical requests* are open at the same time.\n`
        + `_Approve ONE — approving more applies this ${actionLabel(item)} ${group.length} times._\n`
        + `_Others: ${others.map((o) => approvalCards.shortRequestRef(o.requestId)).join(', ')}_`;
    }
  } catch (e) {
    logger.warn(`approvalsInbox: duplicate check failed for ${item.requestId}: ${e.message}`);
  }

  // APX-4 — one compact footer line; the raw UUID never reaches the screen.
  // SAB-1 (owner, 06-Aug-2026) — the bill on demand. "(see below)" was a lie
  // on this card: the forwarded bill sat next to the REQUEST-time DM, which
  // may have scrolled away days before the admin opens the inbox. The chip
  // delivers it right here, as an ephemeral view swept on the next tap.
  // RET-4 — the return card's photo of the goods that came back rides the
  // same chip as the sales bill; only the words change.
  // PAY-2 — a payment request's bill (payload `bill_file_id`) rides the
  // same chip too.
  const docAj = item.actionJSON || {};
  const peekRow = [];
  peekRow.push(...docPeekChips(docAj, idx));
  // VRF-4 — the full bill-check verdict on demand, beside the bill it
  // judged. Offered only when the row carries per-bale detail: a check that
  // ran before VRF-4 persisted counts alone, and a chip that could only
  // repeat the card's own line would teach the thumb to skip it.
  if (require('../services/saleDocVerifyService').recordHasRows(docAj.docVerify)) {
    peekRow.push({ text: '🔬 Bill check', callback_data: `abx:chk:${idx}` });
  }
  // VRF-5 — the re-check door: one tap per admin per request, on its own
  // row under the peeks. Shown on every sale with a bill (a failed first
  // read included — that is the case a re-read helps most).
  let recheckRow = [];
  try {
    const { SALE_ACTIONS: saleActions } = require('../services/saleStockCheck');
    if (saleActions.includes(docAj.action) && docAj.sale_doc_file_id && config.access.adminIds.includes(userId)) {
      const rechecks = (docAj.docVerify && Array.isArray(docAj.docVerify.rechecks)) ? docAj.docVerify.rechecks : [];
      if (rechecks.some((r) => String(r.by) === userId)) {
        recheckRow = [{ text: '🔬 Re-check used', callback_data: 'abx:rck:used' }];
      } else {
        const last = rechecks[rechecks.length - 1];
        let label = '🔬 Re-check bill';
        if (last) {
          let doneBy = String(last.by || '');
          try { doneBy = await approvalCards.resolveUserLabel(last.by, bot); } catch (_) { /* id fallback */ }
          label += ` · done by ${doneBy} ${agoLabel(last.at)}`.replace(/ $/, '');
        }
        recheckRow = [{ text: label, callback_data: `abx:rck:${idx}` }];
      }
    }
  } catch (_) { /* the door is a convenience; the card stands without it */ }
  const docRow = [...(peekRow.length ? [peekRow] : []), ...(recheckRow.length ? [recheckRow] : [])];
  // APF-2 (owner, 08-Aug-2026): a pending sale whose stock is ALL gone gets
  // the two REAL choices — plain Approve could only walk the wizard into a
  // dead end. Same shared judgement as the ⚠️ chips and Sentinel C8; if the
  // Inventory read fails, the normal buttons stand and the executor still
  // refuses safely.
  // APC-1 Phase D — decision chips carry the requestId, never a list index:
  // the tap acts on the request shown on THIS card, however stale the list.
  let decisionRows = [[{ text: '✅ Approve', callback_data: `abx:ok:${item.requestId}` },
    { text: '❌ Reject', callback_data: `abx:no:${item.requestId}` }],
  // APG-1 — a flagged twin is cleared in one tap; the requester is told
  // which request is still open.
  ...((dupNote || (item.actionJSON && item.actionJSON.twinFlag))
    ? [[{ text: '⧉ Reject as duplicate', callback_data: `apg:dup:${item.requestId}` }]] : [])];
  try {
    const { allItemsGone, SALE_ACTIONS } = require('../services/saleStockCheck');
    const aj = item.actionJSON || {};
    if (SALE_ACTIONS.includes(aj.action)
      && allItemsGone(aj, await require('../repositories/inventoryRepository').getAll())) {
      decisionRows = [
        [{ text: '✅ Mark as done (no re-run)', callback_data: `apz:done:${item.requestId}` }],
        [{ text: '❌ Reject', callback_data: `abx:no:${item.requestId}` }],
      ];
    }
  } catch (e) {
    logger.warn(`approvalsInbox: stock-gone button check failed for ${item.requestId}: ${e.message}`);
  }
  // SRF-6 — an admin may override the requester's supplier BEFORE approving.
  {
    const ajSup = item.actionJSON || {};
    const stageSup = String(ajSup.stage || '');
    if (ajSup.action === 'supply_request' && String(item.status || '').toLowerCase() === 'pending'
        && !['dispatch_acceptance', 'completed'].includes(stageSup)) {
      decisionRows.push([{ text: '✎ Assign someone else', callback_data: `srf_rea:${item.requestId}` }]);
    }
  }
  await render(bot, chatId, userId,
    // SLC-1 — the age traffic-light left the chips, so it leaves the card
    // footer too: one vocabulary, and age is a plain fact here.
    `${escCard(card)}\n\n_Requested by ${mdEscape(who)} · ${days > 0 ? `${days}d ago` : 'today'} · ${approvalCards.shortRequestRef(item.requestId)}_${dualNote}${dupNote}`,
    [
      ...decisionRows,
      ...docRow,
      backRow('⬅ Back to list'),
      closeRow(),
    ]);
}

/**
 * Hand a decision to the STANDARD approval handler.
 *
 * The inbox deliberately owns no approval logic: it rebuilds the canonical
 * `approve:<id>` / `reject:<id>` callback and calls the same entry point a
 * DM card would, so every guard and executor runs unchanged. The handler
 * wipes this card's keyboard and reports the outcome on it, so afterwards we
 * send a fresh one-line footer with the way back into the list.
 */
async function delegateDecision(bot, query, userId, ref, decision, opts) {
  const session = sessionStore.get(userId);
  // APC-1 Phase D — decision chips carry the requestId ITSELF. The old
  // index payloads resolved against session._items, which every list render
  // rewrites — a leftover card's index could land on a DIFFERENT
  // still-pending request. Legacy numeric payloads (pre-deploy cards) are
  // honoured via the snapshot while it exists; new chips need no session
  // at all — the delegated handler carries every guard.
  let requestId = null;
  if (/^\d{1,4}$/.test(String(ref))) {
    const item = session && (session._items || [])[Number(ref)];
    requestId = item && item.requestId;
  } else if (String(ref || '').length > 4) {
    requestId = String(ref);
  }
  if (!requestId) {
    if (session) await renderItems(bot, chatId(query), userId);
    else { try { await bot.answerCallbackQuery(query.id, { text: 'This card expired — open the Approvals Inbox again.' }); } catch (_) { /* ignore */ } }
    return;
  }

  const approvalEvents = require('../events/approvalEvents');
  const delegated = Object.assign(Object.create(Object.getPrototypeOf(query)), query, {
    data: `${decision}:${requestId}`,
  });
  let outcome = null;
  try {
    outcome = await approvalEvents.handleApprovalCallback(bot, delegated, decision, opts);
  } catch (e) {
    logger.error(`approvalsInbox: ${decision} of ${requestId} failed: ${e.message}`);
    try {
      await bot.sendMessage(chatId(query), `⚠️ Could not ${decision} ${requestId}: ${e.message}`);
    } catch (_) { /* ignore */ }
  }

  if (!session) return; // decision done; no inbox to re-anchor
  // PAY-6 — the tap only drew the "Pay from which account?" picker: nothing
  // was decided, so this card stays as it is (its buttons, no footer). The
  // pick comes back through here (paymentFlow.pickPayFrom) and ends below.
  if (outcome && outcome.asked) return;
  // APR-OLD review (19-Dec-2026) — a request that could not be READ was not
  // decided either: the card stays for another try, as the alert says.
  if (outcome && outcome.refused === 'unreadable') return;

  // The decided card is now a record. Re-anchor the inbox onto a FRESH
  // message so the admin can carry straight on — and so this never competes
  // with the sale-enrichment prompts an approval may kick off.
  // Re-count from a fresh read: the row just decided is no longer pending.
  // A failed read must not lose the admin's place, so fall back to a count
  // that simply excludes the row we just acted on.
  let remaining = Math.max(0, (session._items || []).length - 1);
  try {
    const { pending, dupIdx } = await loadQueue();
    remaining = itemsForCategory(session, pending, dupIdx).length;
  } catch (e) {
    logger.warn(`approvalsInbox: recount after ${decision} failed: ${e.message}`);
  }
  session.flowMessageId = null;
  session.page = 0;
  sessionStore.set(userId, session);
  await render(bot, chatId(query), userId,
    `🛂 ${titleFor(session.category)} — *${remaining}* still pending.`,
    [
      [{ text: `⬅ Back to ${remaining ? 'list' : 'categories'}`, callback_data: 'abx:back' }],
      [{ text: '🏠 Menu', callback_data: 'act:__back__' }],
    ]);
}

function chatId(query) {
  return query && query.message && query.message.chat && query.message.chat.id;
}

/* ──────────────────────────── callbacks ─────────────────────────── */

/**
 * Route an `abx:*` callback.
 * @param {object} bot @param {object} query
 * @returns {Promise<boolean>} true when handled
 */
async function handleCallback(bot, query) {
  const data = query.data || '';
  if (!data.startsWith('abx:')) return false;
  const userId = String(query.from.id);
  const cid = chatId(query);

  // Approve/Reject must NOT be pre-answered here — the delegated handler
  // answers the query itself (and a second answer is dropped by Telegram).
  const delegating = data.startsWith('abx:ok:') || data.startsWith('abx:no:') || data.startsWith('abx:rck:');
  if (!delegating) {
    try { await bot.answerCallbackQuery(query.id); } catch (_) { /* ignore */ }
  }
  // SAB-1 — bills delivered by 📄 are peeks, not chat residents: any next
  // inbox tap sweeps them (same contract as the transfer doc views).
  // VRF-4 — a peek tap sweeps only its OWN kind: tapping 📄 again replaces
  // the earlier bill, tapping 🔬 replaces the earlier verdict, and the two
  // stay up together — the verdict names the bill rows to look at, so the
  // bill must still be on screen. Every other tap sweeps everything.
  // EDB-3 — a request with two pictures (a bale switch): each chip replaces
  // only its OWN earlier copy, so both pictures can be on screen together.
  const peekKind = data.startsWith('abx:doc:') ? docKindOf(data) : ((data.startsWith('abx:chk:') || data.startsWith('abx:rck:')) ? 'chk' : null);
  try {
    await require('../services/ephemeralDocs').sweep(bot, userId, peekKind ? { kind: peekKind } : {});
  } catch (_) { /* best-effort */ }

  // REV-1 — ↩️ Revert this sale, from the sale's own decided record: ask
  // first (it undoes stock and ledger), then raise the dual-admin request.
  if (data.startsWith('abx:rev:') || data.startsWith('abx:revyes:')) {
    const yes = data.startsWith('abx:revyes:');
    const session0 = sessionStore.get(userId);
    const idx = parseInt(data.slice(yes ? 'abx:revyes:'.length : 'abx:rev:'.length), 10);
    const item = session0 && Array.isArray(session0._items) ? session0._items[idx] : null;
    if (!item) { await renderItems(bot, cid, userId); return true; }
    const saleRevert = require('../services/saleRevert');
    const backToRecord = [{ text: '⬅ Back', callback_data: `abx:i:${idx}` }];
    let live = null;
    try { live = await approvalQueueRepository.getByRequestId(item.requestId); } catch (_) { /* refused below */ }
    if (!live || !saleRevert.eligible(live, userId)) {
      await render(bot, cid, userId, '↩️ Only an admin can ask for the revert of an approved sale.', [backToRecord, closeRow()]);
      return true;
    }
    let card = '';
    // FIX-INBOX — the sale is approved (eligible() says so): the record card.
    try { card = await approvalCards.buildCardFromActionJSON(live.actionJSON, { decided: true }) || ''; } catch (_) { /* bare */ }
    if (!yes) {
      await render(bot, cid, userId,
        `↩️ *Revert this sale?*\n\n${escCard(card)}\n\n`
        + 'Every bale and than of it goes back to available.\n'
        + 'The customer\'s ledger entry for it is reversed.\n'
        + 'Two admins must approve. You cannot approve your own request.',
        [[{ text: '↩️ Yes, ask for the revert', callback_data: `abx:revyes:${idx}` }], backToRecord, closeRow()]);
      return true;
    }
    let res;
    try { res = await saleRevert.request({ bot, userId, sale: live }); } catch (e) {
      logger.error(`approvalsInbox: revert request failed for ${item.requestId}: ${e.message}`);
      res = { ok: false, reason: `Could not send: ${e.message}. Nothing was changed.` };
    }
    if (!res.ok) {
      await render(bot, cid, userId, `↩️ ${mdEscape(res.reason)}`, [backToRecord, closeRow()]);
      return true;
    }
    await render(bot, cid, userId,
      `⏳ *Revert sent for approval*\n\n${mdEscape(res.payload.customer || '')}${res.payload.goods ? ` · ${mdEscape(res.payload.goods)}` : ''}\n`
      + `Sale ${mdEscape(res.payload.saleRef)} · Ref ${approvalCards.shortRequestRef(res.requestId)}\n\n`
      + 'Nothing changes until two admins approve it.',
      [require('../services/approvalGate').receiptRow(res.requestId), backToRecord, closeRow()]);
    return true;
  }

  // SAB-1 — deliver the sales bill for the card being viewed.
  if (data.startsWith('abx:doc:')) {
    const session0 = sessionStore.get(userId);
    // FIX-EDBPHOTO — `abx:doc:<idx>[:<n>]`: no n = the first attachment.
    const [idxPart, nPart] = data.slice('abx:doc:'.length).split(':');
    const idx = parseInt(idxPart, 10);
    const n = nPart === undefined ? 0 : parseInt(nPart, 10);
    const item = session0 && Array.isArray(session0._items) ? session0._items[idx] : null;
    // RET-4 — the same chip delivers the return card's photo of the goods;
    // PAY-2 — and a payment request's bill.
    const peek = item && Number.isInteger(n) && n >= 0 ? (docPeeks(item.actionJSON || {})[n] || null) : null;
    if (!peek) {
      try { await bot.answerCallbackQuery(query.id, { text: 'No bill attached to this request.', show_alert: true }); } catch (_) { /* answered above */ }
      return true;
    }
    const docFile = peek.fileId;
    const caption = `${peek.label} — ${approvalCards.shortRequestRef(item.requestId)}`;
    // A picture sent as a File has a DOCUMENT file_id — its recorded type
    // decides the sender, exactly like the sales bill's.
    const { asPhoto } = peek;
    let sent = null;
    try {
      sent = asPhoto
        ? await bot.sendPhoto(cid, docFile, { caption })
        : await bot.sendDocument(cid, docFile, { caption });
    } catch (_) {
      // Stored kind can be wrong for old rows — the other sender is the fallback.
      try {
        sent = asPhoto
          ? await bot.sendDocument(cid, docFile, { caption })
          : await bot.sendPhoto(cid, docFile, { caption });
      } catch (e2) { logger.warn(`approvalsInbox: bill send failed for ${item.requestId}: ${e2.message}`); }
    }
    if (sent && sent.message_id) {
      require('../services/ephemeralDocs').track(bot, userId, cid, sent.message_id, docKindOf(data));
    }
    return true;
  }

  // VRF-4 — replay the bill-check verdict for the card being viewed: every
  // flagged bale with its full reason, rebuilt from the persisted record by
  // the same builder that wrote the original (no second OCR read). Same
  // ephemeral contract as the bill: a peek, swept on the next inbox tap.
  if (data.startsWith('abx:chk:')) {
    const session0 = sessionStore.get(userId);
    const idx = parseInt(data.slice('abx:chk:'.length), 10);
    const item = session0 && Array.isArray(session0._items) ? session0._items[idx] : null;
    const aj = item && item.actionJSON;
    // APX-4 — the short ref heads the replay; the raw UUID never reaches the
    // screen. maxChars keeps a pathological bill under Telegram's 4096 by
    // dropping middle rows, never the header or the Verdict footer.
    const msg = aj ? require('../services/saleDocVerifyService')
      .verdictMessageFromRecord(approvalCards.shortRequestRef(item.requestId), aj.docVerify, { maxChars: 4000 }) : '';
    if (!msg) {
      try { await bot.answerCallbackQuery(query.id, { text: 'No bill-check detail on this request.', show_alert: true }); } catch (_) { /* answered above */ }
      return true;
    }
    let sent = null;
    try {
      sent = await bot.sendMessage(cid, msg);
    } catch (e) { logger.warn(`approvalsInbox: bill-check replay failed for ${item.requestId}: ${e.message}`); }
    if (sent && sent.message_id) {
      require('../services/ephemeralDocs').track(bot, userId, cid, sent.message_id, 'chk');
    }
    return true;
  }

  if (data === 'abx:noop') return true;

  if (!config.access.adminIds.includes(userId)) {
    try { await bot.answerCallbackQuery(query.id, { text: 'Approvals are admin-only.', show_alert: true }); } catch (_) { /* ignore */ }
    return true;
  }

  // VRF-5 — re-check the attached bill: one tap per admin per request.
  if (data === 'abx:rck:used') {
    try { await bot.answerCallbackQuery(query.id, { text: 'You have used your re-check on this request.', show_alert: true }); } catch (_) { /* ignore */ }
    return true;
  }
  if (data.startsWith('abx:rck:')) {
    const session0 = sessionStore.get(userId);
    const idx = parseInt(data.slice('abx:rck:'.length), 10);
    const item = session0 && Array.isArray(session0._items) ? session0._items[idx] : null;
    if (!item) {
      try { await bot.answerCallbackQuery(query.id, { text: 'Open the inbox again.', show_alert: true }); } catch (_) { /* ignore */ }
      return true;
    }
    let byLabel = userId;
    try { byLabel = await approvalCards.resolveUserLabel(userId, bot); } catch (_) { /* id fallback */ }
    const r = await require('../services/saleDocVerifyService').recheckBill(bot, item.requestId, { by: userId, byLabel });
    const notice = r.status === 'done' ? 'Bill re-checked.'
      : r.status === 'unreadable' ? 'Could not read the bill — compare by hand.'
        : r.status === 'fresh' ? 'Re-checked moments ago by another admin — showing that result.'
          : r.status === 'used' ? 'You have used your re-check on this request.'
            : `Not re-checked: ${r.reason || 'unavailable'}.`;
    try { await bot.answerCallbackQuery(query.id, { text: notice, show_alert: r.status !== 'done' }); } catch (_) { /* ignore */ }
    if (['done', 'unreadable', 'fresh'].includes(r.status)) {
      // The list is a snapshot — carry the fresh verdict into it so the
      // redraw (and every later open of this card) shows it.
      try {
        const live = await approvalQueueRepository.getByRequestId(item.requestId);
        if (live && live.actionJSON) item.actionJSON = live.actionJSON;
        else if (r.record) item.actionJSON = { ...(item.actionJSON || {}), docVerify: r.record };
      } catch (_) { if (r.record) item.actionJSON = { ...(item.actionJSON || {}), docVerify: r.record }; }
      sessionStore.set(userId, session0);
      await renderItem(bot, cid, userId, idx);
    }
    return true;
  }

  // APC-1 Phase D — decisions carry their requestId, so an expired inbox
  // session must not swallow the tap into a "pick a category" reset: the
  // delegated handler owns every guard and needs no session.
  if (data.startsWith('abx:ok:')) {
    await delegateDecision(bot, query, userId, data.slice('abx:ok:'.length), 'approve');
    return true;
  }
  if (data.startsWith('abx:no:')) {
    await delegateDecision(bot, query, userId, data.slice('abx:no:'.length), 'reject');
    return true;
  }

  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) {
    sessionStore.set(userId, {
      type: SESSION_TYPE, step: 'pick_category',
      flowMessageId: query.message.message_id,
      ttlMs: 20 * 60 * 1000,
      category: '', page: 0, _items: [],
    });
    await renderCategories(bot, cid, userId);
    return true;
  }

  if (data === 'abx:close') {
    sessionStore.clear(userId, 'completed');
    try {
      await bot.editMessageText('🛂 Closed.', {
        chat_id: cid, message_id: query.message.message_id,
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] },
      });
    } catch (_) { /* ignore */ }
    return true;
  }

  if (data === 'abx:back') {
    if (session.step === 'view_item') { await renderItems(bot, cid, userId); return true; }
    // LOC-1 — Back from a location-filtered list returns to the location
    // chips, not all the way out to the categories.
    if (session.step === 'pick_item' && session.category === 'sales' && session.location) {
      session.location = '';
      session.page = 0;
      sessionStore.set(userId, session);
      await renderItems(bot, cid, userId);
      return true;
    }
    if (session.step === 'pick_location') { await renderCategories(bot, cid, userId); return true; }
    if (session.step === 'pick_item' && session.category) { await renderCategories(bot, cid, userId); return true; }
    await renderCategories(bot, cid, userId);
    return true;
  }

  if (data.startsWith('abx:cat:')) {
    session.category = data.slice('abx:cat:'.length);
    session.page = 0;
    session.location = '';           // LOC-1 — a fresh category asks again
    sessionStore.set(userId, session);
    await renderItems(bot, cid, userId);
    return true;
  }

  // LOC-1 — a location chip narrows the sales list to that city's places.
  if (data.startsWith('abx:loc:')) {
    session.location = decodeURIComponent(data.slice('abx:loc:'.length));
    session.page = 0;
    sessionStore.set(userId, session);
    await renderItems(bot, cid, userId, { skipLocationPicker: true });
    return true;
  }

  if (data.startsWith('abx:pg:')) {
    session.page = parseInt(data.slice('abx:pg:'.length), 10) || 0;
    sessionStore.set(userId, session);
    await renderItems(bot, cid, userId);
    return true;
  }

  if (data.startsWith('abx:i:')) {
    await renderItem(bot, cid, userId, parseInt(data.slice('abx:i:'.length), 10));
    return true;
  }

  if (data.startsWith('abx:trf:')) {
    // Transfers are actioned in their own flow, never approved here.
    const item = (session._items || [])[parseInt(data.slice('abx:trf:'.length), 10)];
    if (!item) { await renderItems(bot, cid, userId); return true; }
    // TRF-9b — opening a card is navigation: sweep fetched doc views.
    try { await require('../services/ephemeralDocs').sweep(bot, userId); } catch (_) { /* viewer state only */ }
    try {
      // TRF-10 — the card replaces THIS list in place; ⬅ Back re-renders it.
      await require('../flows/transferFlow').showActionCard(bot, query, item.requestId, { backCb: 'abx:cat:transfers' });
    } catch (e) {
      logger.warn(`approvalsInbox: transfer card ${item.requestId} failed: ${e.message}`);
      try { await bot.sendMessage(cid, `🚚 Open 📋 Transfers to action ${item.requestId}.`); } catch (_) { /* ignore */ }
    }
    return true;
  }

  if (data.startsWith('abx:ok:')) {
    // Unreachable in practice (handled pre-session above); kept as a guard.
    await delegateDecision(bot, query, userId, data.slice('abx:ok:'.length), 'approve');
    return true;
  }
  if (data.startsWith('abx:no:')) {
    await delegateDecision(bot, query, userId, data.slice('abx:no:'.length), 'reject');
    return true;
  }

  logger.warn(`approvalsInboxFlow: unhandled callback ${data}`);
  return true;
}

module.exports = {
  start,
  handleCallback,
  delegateDecision, // PAY-6 — a paying-account pick that began on an inbox card
  SESSION_TYPE,
  _internals: {
    categoryOf, ageDays, ageDot, CATEGORIES, TRANSFER_ACTIONS, STALE_DAYS,
    saleGoods, // SELL-T3e
    docPeek, // PRS-1 — the one attachment a card can show
    docPeeks, // FIX-EDBPHOTO — every attachment a card can show
    // DEC-1
    recentDecided, decidedChip, decidedAt, DECIDED_MAX,
    _resetResolvedCache: () => { _resolvedCache = { at: 0, rows: null }; },
  },
};
