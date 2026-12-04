/**
 * Admin Activity Feed (T2).
 *
 * Single fan-out point for "broadcast" notifications that should reach
 * admins (and other principals later). Each admin can opt OUT per
 * event type via the Notifications screen, persisted in the
 * Users.notification_prefs column.
 *
 * Why this exists:
 *   - Multiple call sites in controllers used to loop over
 *     `config.access.adminIds` and call `bot.sendMessage` directly.
 *     That made it impossible to centrally honor per-admin preferences
 *     or to add new principals (finance, dept heads) later.
 *   - This service is the single chokepoint. New event types live in
 *     DEFAULT_POLICY below; the UI in notificationsFlow.js renders one
 *     toggle per type.
 *
 * Backward compatibility:
 *   - When a user has no prefs row (or an empty/malformed JSON),
 *     DEFAULT_POLICY decides. The default for every event type that
 *     existed before T2 is `true` — so today's behavior is preserved
 *     until an admin explicitly toggles something off.
 *   - New (T2-introduced) event types default to `false` so the system
 *     doesn't ambush admins with new noise on install.
 */

'use strict';

const config = require('../config');
const usersRepo = require('../repositories/usersRepository');
const logger = require('../utils/logger');

// ---------------------------------------------------------------------------
// Event catalog
// ---------------------------------------------------------------------------
// Tuple format: [eventType, label, group, defaultOn]
//
// `label` is what the toggle screen renders; `group` is a UI bucket
// (📋 Tasks / 🛒 Orders / 💰 Finance). `defaultOn` is what
// DEFAULT_POLICY returns when the user has no override stored.
//
// Order in this list is the order of the toggle screen.
// ---------------------------------------------------------------------------

const CATALOG = Object.freeze([
  ['task.assigned',    'Task assigned in your org',          'tasks',   true ],
  ['task.completed',   'Task signed off (completed)',        'tasks',   true ],
  ['task.dropped',     'Task dropped by a manager',          'tasks',   true ],
  ['task.declined',    'Doer declined a task',               'tasks',   true ],
  ['task.priority',    'Priority changed on a live task',    'tasks',   false],

  ['order.created',    'New order proposed',                 'orders',  true ],
  ['order.accepted',   'Order accepted by salesperson',      'orders',  true ],
  ['order.delivered',  'Order delivered',                    'orders',  true ],

  ['payout.paid',      'Payout disbursed (finance only)',    'finance', true ],

  // P2 — Goods Receipt + warehouse-structure events. goods.received is
  // default-ON because every admin should know when stock arrives;
  // warehouse.added is default-ON because dual-admin sign-off means two
  // admins already saw it, and the audit row keeps everyone aligned.
  ['goods.received',   'Goods received at a warehouse',      'inventory', true ],
  ['warehouse.added',  'New warehouse registered',           'inventory', true ],
  ['warehouse.renamed','Warehouse renamed',                  'inventory', true ],

  // P4 — Procurement Order lifecycle. po.created is default-ON; po.received
  // is default-ON so an admin who isn't drafting POs still sees deliveries
  // close out. po.partial is default-OFF (noisy on multi-truck deliveries
  // — admins can flip it on if they want close visibility).
  ['po.created',       'Procurement Order drafted',          'inventory', true ],
  ['po.received',      'Procurement Order fully received',   'inventory', true ],
  ['po.partial',       'Procurement Order partially received','inventory', false],
  // PWK-1 (owner, 04-Dec-2026) — the daily 📷 Photos needed card, on from day one.
  ['photo.missing',    'Designs without a photo',            'inventory', true ],

  // ATT-N1 (owner, 26-Oct-2026): "broadcast to all the admins" — default-ON
  // by the owner's word, unlike other T2-era additions. Each admin can still
  // switch it off for their own phone; Settings ATTENDANCE_NOTIFY_IDS re-routes
  // it to one holder and bypasses this feed entirely.
  ['attendance.marked', 'Employee marked attendance',        'attendance', true ],
]);

const DEFAULT_POLICY = Object.freeze(
  Object.fromEntries(CATALOG.map(([k, , , def]) => [k, def]))
);

const GROUP_META = Object.freeze({
  tasks:     { icon: '📋', label: 'Tasks' },
  orders:    { icon: '🛒', label: 'Orders / Sales' },
  finance:   { icon: '💰', label: 'Finance' },
  inventory: { icon: '🏭', label: 'Inventory / Warehouses' },
  attendance: { icon: '🕘', label: 'Attendance' },
});

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * @returns {boolean} whether `eventType` should be delivered given the
 *   user's stored prefs. Missing/malformed prefs fall back to
 *   DEFAULT_POLICY for that event.
 */
function isEnabled(prefs, eventType) {
  if (!prefs || typeof prefs !== 'object' || prefs._malformed) {
    return DEFAULT_POLICY[eventType] !== false;
  }
  if (Object.prototype.hasOwnProperty.call(prefs, eventType)) {
    return !!prefs[eventType];
  }
  return DEFAULT_POLICY[eventType] !== false;
}

/**
 * Broadcast a feed event to every admin who has it enabled. Best-effort:
 * per-admin failures are logged and swallowed so one bad chat_id never
 * blocks the rest.
 *
 * @param {Object}  bot          telegram-bot-api instance
 * @param {string}  eventType    one of CATALOG keys (see top of file)
 * @param {string}  text         message body (Markdown unless overridden in opts)
 * @param {Object}  [opts]       passed straight to bot.sendMessage
 * @param {Object}  [extra]
 * @param {string}  [extra.excludeUserId]  skip this user id (e.g. the actor)
 * @returns {Promise<{sent:number, skipped:number}>}
 */
async function notify(bot, eventType, text, opts = {}, extra = {}) {
  const adminIds = (config && config.access && config.access.adminIds) || [];
  if (!adminIds.length) return { sent: 0, skipped: 0 };
  const excludeId = extra.excludeUserId ? String(extra.excludeUserId) : null;

  let sent = 0;
  let skipped = 0;
  // IDR-3 — report WHERE each copy landed, so a caller keeping one living
  // card per subject can edit those messages in place instead of sending a
  // fresh card every time. Purely additive: existing callers read only
  // .sent/.skipped and are unaffected.
  const deliveries = [];

  for (const rawId of adminIds) {
    const id = String(rawId);
    if (excludeId && id === excludeId) { skipped += 1; continue; }
    let prefs = null;
    try {
      const u = await usersRepo.findByUserId(id);
      prefs = u ? u.notification_prefs : null;
    } catch (e) {
      logger.warn(`adminFeed.notify: prefs lookup failed for ${id}: ${e.message}`);
    }
    if (!isEnabled(prefs, eventType)) { skipped += 1; continue; }
    try {
      const m = await bot.sendMessage(id, text, opts);
      sent += 1;
      if (m && m.message_id) deliveries.push({ adminId: id, messageId: m.message_id });
    } catch (e) {
      // A Markdown parse failure (unescaped user data in `text`) must not
      // silently drop the notification — retry once as plain text.
      try {
        const plainOpts = { ...opts };
        delete plainOpts.parse_mode;
        const m2 = await bot.sendMessage(id, text, plainOpts);
        sent += 1;
        if (m2 && m2.message_id) deliveries.push({ adminId: id, messageId: m2.message_id });
      } catch (e2) {
        logger.warn(`adminFeed.notify: send to ${id} failed for ${eventType}: ${e2.message}`);
        skipped += 1;
      }
    }
  }
  return { sent, skipped, deliveries };
}

/**
 * IDR-3 — repaint copies already delivered by notify().
 *
 * One subject, one card per admin: when the same subject produces more
 * news (another message from the same stranger), the card each admin holds
 * is EDITED rather than joined by a sibling. Never throws — a card that has
 * been deleted, or is too old to edit, simply reports itself as not
 * repainted, and the caller decides whether that warrants a fresh send.
 *
 * @param {object} bot
 * @param {Array<{adminId:string, messageId:number}>} deliveries from notify()
 * @returns {Promise<{edited:number, failed:number}>}
 */
async function editDelivered(bot, deliveries, text, opts = {}) {
  let edited = 0;
  let failed = 0;
  for (const d of deliveries || []) {
    if (!d || !d.adminId || !d.messageId) { failed += 1; continue; }
    try {
      await bot.editMessageText(text, { chat_id: d.adminId, message_id: d.messageId, ...opts });
      edited += 1;
    } catch (e) {
      // An identical repaint is success, not failure — the card is already
      // correct (the same isNotModified rule the flow renderers follow).
      if (/not modified/i.test(e && e.message)) { edited += 1; continue; }
      failed += 1;
    }
  }
  return { edited, failed };
}

/** All event types in declaration order — used by the toggle screen. */
function listEventTypes() {
  return CATALOG.map(([k]) => k);
}

/** Catalog entry shape: { eventType, label, group, default } */
function getCatalogEntry(eventType) {
  const row = CATALOG.find(([k]) => k === eventType);
  return row ? { eventType: row[0], label: row[1], group: row[2], default: row[3] } : null;
}

function listGroups() {
  return Object.entries(GROUP_META).map(([id, meta]) => ({ id, ...meta }));
}

module.exports = {
  notify,
  editDelivered,
  isEnabled,
  listEventTypes,
  getCatalogEntry,
  listGroups,
  DEFAULT_POLICY,
  CATALOG,
  GROUP_META,
};
