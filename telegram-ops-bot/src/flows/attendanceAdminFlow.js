/**
 * ATT-C2 — Attendance Admin hub.
 *
 * Sub-screens reachable from menu → 🗓 Human Resources → 🗓 Attendance:
 *   • 👥 Required Users — toggleable multi-select from active users.
 *   • 📍 Locations      — add/remove items in ATTENDANCE_LOCATIONS.
 *   • ⏰ Reminder Time  — HH:MM
 *   • 🌙 Report Time    — HH:MM
 *   • 🕒 Cutoff Time    — HH:MM
 *   • 📅 Working Days   — toggleable Mon..Sun
 *   • 🌐 Timezone       — IANA string
 *   • 📊 Today's View   — live present-list + missing-list
 *   • ✍️ Mark on Behalf — pick user → pick location → markPresent(adminUserId)
 *
 * All settings persist to the `Settings` sheet through attendanceService.
 * Admin overrides (mark on behalf) hit the same `markPresent` path with
 * `adminUserId` set so audit trail and `logged_via=admin` flow naturally.
 *
 * Callback namespace: `atd_adm:*` (ATT-E1 adds `atd_adm:ev:<id>` for one
 * person's evidence and `atd_adm:sel:<id>` for their selfie). Free-text
 * input is required only for
 * the three time/timezone screens; everything else is buttons.
 *
 * Session shape (when waiting for text):
 *   {
 *     type: 'attendance_admin_flow',
 *     step: 'await_time:reminder' | 'await_time:report' | 'await_time:cutoff'
 *         | 'await_tz' | 'await_location_new' | 'await_required_id'
 *         | 'await_behalf_picker' (no text expected — kept for symmetry)
 *         | null,
 *     flowMessageId,
 *     behalfTarget: { telegram_id, name } | null,
 *   }
 */

'use strict';

const sessionStore = require('../utils/sessionStore');
const auth = require('../middlewares/auth');
const usersRepo = require('../repositories/usersRepository');
const attendanceService = require('../services/attendanceService');
const attendanceRepo = require('../repositories/attendanceRepository');
const auditLogRepo = require('../repositories/auditLogRepository');
const logger = require('../utils/logger');
const fmtDate = require('../utils/formatDate');
const { isNotModified } = require('../utils/telegramUI');
const attendanceChase = require('../services/attendanceChase');
const { mdEscape: mdEsc } = require('../utils/flowKit');

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TZ_RE = /^[A-Za-z_/+\-0-9]{2,64}$/;
const WORK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// ---------------------------------------------------------------------------
// Anchored render helper
// ---------------------------------------------------------------------------

async function render(bot, chatId, userId, text, keyboardRows) {
  const session = sessionStore.get(userId) || {};
  const reply_markup = { inline_keyboard: keyboardRows };
  if (session.flowMessageId) {
    try {
      await bot.editMessageText(text, {
        chat_id: chatId, message_id: session.flowMessageId,
        parse_mode: 'Markdown', reply_markup, disable_web_page_preview: true,
      });
      return session.flowMessageId;
    } catch (e) {
      // screen already correct — success, not a reason to send a new card
      if (isNotModified(e)) return session.flowMessageId;
    }
  }
  const sent = await bot.sendMessage(chatId, text, {
    parse_mode: 'Markdown', reply_markup, disable_web_page_preview: true,
  });
  // Ensure we have a session row to remember the anchor.
  if (!sessionStore.get(userId)) {
    sessionStore.set(userId, {
      type: 'attendance_admin_flow', step: null, flowMessageId: sent.message_id,
      behalfTarget: null,
    });
  } else {
    const s = sessionStore.get(userId);
    s.flowMessageId = sent.message_id;
    sessionStore.set(userId, s);
  }
  return sent.message_id;
}

const { menuRow: homeRow } = require('../utils/flowKit').rowsFor('atd_adm');
function backRow() { return [{ text: '⬅ Back to Attendance', callback_data: 'atd_adm:home' }]; }

// ---------------------------------------------------------------------------
// Entry — top-level hub card
// ---------------------------------------------------------------------------

async function start(bot, chatId, userId, messageId = null) {
  if (!auth.isAdmin(userId)) {
    try { await bot.sendMessage(chatId, 'Admin only.'); } catch (_) {}
    return;
  }
  sessionStore.set(userId, {
    type: 'attendance_admin_flow', step: null,
    flowMessageId: messageId || null,
    behalfTarget: null,
    // Admin config sessions are long-lived; default 5-min TTL expired
    // mid-configuration.
    ttlMs: 30 * 60 * 1000,
  });
  await renderHub(bot, chatId, userId);
}

function fmtHHmm(iso, timezone) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'Africa/Lagos',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(iso));
  } catch (_) { return iso.slice(11, 16); }
}

async function buildTodayPanel(cfg) {
  // Returns markdown text for the embedded "Today's Status" panel at the
  // top of the admin hub card. Always concise; never throws.
  let usersAll = [];
  try { usersAll = await usersRepo.getAll(); } catch (_) {}
  const activeMap = new Map(
    usersAll
      .filter((u) => String(u.status || 'active').trim().toLowerCase() === 'active' && u.user_id)
      .map((u) => [String(u.user_id), u]),
  );
  const reqValid = cfg.requiredUsers.filter((id) => activeMap.has(id));
  let todayDate = '';
  let todayRows = [];
  try {
    const got = await attendanceService.getTodayAll(cfg.timezone);
    todayDate = got.date;
    todayRows = got.rows;
  } catch (_) {}
  const loggedIds = new Set(todayRows.map((r) => r.telegram_id));
  const marked = reqValid.filter((id) => loggedIds.has(id));
  const missing = reqValid.filter((id) => !loggedIds.has(id));
  const presentLines = marked.length
    ? marked.map((id) => {
        const u = activeMap.get(id);
        const e = todayRows.find((r) => r.telegram_id === id);
        const loc = e ? e.location : '?';
        const t = e ? fmtHHmm(e.logged_at, cfg.timezone) : '';
        const via = e && e.logged_via === 'admin' ? ' _(via admin)_' : '';
        return `  ✅ ${(u && u.name) || id} — ${loc} · ${t}${via}`;
      }).join('\n')
    : '  _(no one yet)_';
  const missingLines = missing.length
    ? missing.map((id) => {
        const u = activeMap.get(id);
        return `  ⏳ ${(u && u.name) || id}`;
      }).join('\n')
    : '  _(everyone has logged)_';
  return {
    text:
      `📊 *Today — ${todayDate ? fmtDate(todayDate) : '—'}*  ·  *${marked.length}/${reqValid.length}* marked\n\n`
      + `${presentLines}\n\n`
      + `*Not yet logged (${missing.length}):*\n${missingLines}`,
    counts: { marked: marked.length, required: reqValid.length, missing: missing.length },
  };
}

async function renderHub(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  const { active: reqActive, ghost } = await attendanceService.getRequiredUsersDetailed();
  const reqValidCount = reqActive.length;
  const locCount = cfg.locations.length;
  const wd = cfg.workingDays.join(', ');
  const todayPanel = await buildTodayPanel(cfg);

  const ghostHint = ghost.length
    ? `\n\n_⚠️ ${ghost.length} ghost ID(s) found in your required-users list; they auto-clean the next time you toggle._`
    : '';

  const anchored = cfg.locations.filter((l) => attendanceService.coordsFor(cfg, l)).length;
  const text =
    `${todayPanel.text}\n\n`
    + '━━━━━━━━━━━━━━\n'
    + '🗓 *Attendance — Admin Hub*\n\n'
    + `*Required:* ${reqValidCount} active employees  ·  *Locations:* ${locCount}\n`
    + `*Times:* reminder ${cfg.reminderTime} · deadline ${cfg.deadlineTime} · report ${cfg.reportTime} · cutoff ${cfg.cutoffTime}\n`
    + `*Verification:* ${cfg.verifyMode}  ·  *GPS anchors:* ${anchored}/${locCount}\n`
    + `*Timezone:* ${cfg.timezone}  ·  *Working days:* ${wd}${ghostHint}\n\n`
    + '_Tap a tile to manage._';

  await render(bot, chatId, userId, text, [
    [{ text: `👥 Required Users (${reqValidCount})`, callback_data: 'atd_adm:req' },
     { text: `📍 Locations (${locCount})`,            callback_data: 'atd_adm:loc' }],
    [{ text: `⏰ Reminder ${cfg.reminderTime}`,       callback_data: 'atd_adm:time:reminder' },
     { text: `🌙 Report ${cfg.reportTime}`,           callback_data: 'atd_adm:time:report' }],
    [{ text: `🕒 Cutoff ${cfg.cutoffTime}`,           callback_data: 'atd_adm:time:cutoff' },
     { text: `🌐 ${cfg.timezone}`,                    callback_data: 'atd_adm:tz' }],
    [{ text: '📅 Working Days',                       callback_data: 'atd_adm:days' }],
    [{ text: `🛡 Verification: ${cfg.verifyMode}`,    callback_data: 'atd_adm:verify' },
     { text: '🗺 GPS Anchors',                        callback_data: 'atd_adm:gps' }],
    [{ text: '📊 Today\'s Full View',                 callback_data: 'atd_adm:today' },
     { text: '✍️ Mark on Behalf',                    callback_data: 'atd_adm:behalf' }],
    [{ text: '🔁 Refresh',                            callback_data: 'atd_adm:home' }],
    homeRow(),
  ]);
}

// ---------------------------------------------------------------------------
// ATT-C4 — verification mode + per-location GPS anchors
// ---------------------------------------------------------------------------

const VERIFY_MODES = ['none', 'location', 'photo', 'location+photo'];

async function renderVerify(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  const rows = VERIFY_MODES.map((m) => ([{
    text: `${cfg.verifyMode === m ? '✅' : '▫️'} ${m}`,
    callback_data: `atd_adm:verify_set:${m}`,
  }]));
  rows.push([{ text: '⬅ Back', callback_data: 'atd_adm:home' }]);
  await render(bot, chatId, userId,
    '🛡 *Attendance Verification*\n\n'
    + 'What must an employee provide when marking?\n\n'
    + '▫️ *none* — one tap (V1 behavior)\n'
    + '▫️ *location* — share device GPS; checked against the location\'s anchor\n'
    + '▫️ *photo* — send a fresh photo (same-day duplicates rejected)\n'
    + '▫️ *location+photo* — both\n\n'
    + '_Location checks need a GPS anchor per location — set them under 🗺 GPS Anchors._',
    rows);
}

async function applyVerifyMode(bot, chatId, userId, mode) {
  if (!VERIFY_MODES.includes(mode)) return renderVerify(bot, chatId, userId);
  await attendanceService.setConfigKey(attendanceService.KEYS.VERIFY_MODE, mode);
  try {
    await auditLogRepo.append('attendance.verify_mode_changed', { mode }, userId);
  } catch (_) {}
  await renderHub(bot, chatId, userId);
}

async function renderGpsList(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  if (!cfg.locations.length) {
    await render(bot, chatId, userId, '🗺 *GPS Anchors*\n\n_No locations configured yet — add locations first._',
      [[{ text: '⬅ Back', callback_data: 'atd_adm:home' }]]);
    return;
  }
  const rows = cfg.locations.map((l) => {
    const a = attendanceService.coordsFor(cfg, l);
    return [{
      text: `${a ? '✅' : '▫️'} ${l}${a ? ` (${a.radiusM} m)` : ' — not set'}`,
      callback_data: `atd_adm:gps_set:${encodeURIComponent(l)}`,
    }];
  });
  rows.push([{ text: '⬅ Back', callback_data: 'atd_adm:home' }]);
  await render(bot, chatId, userId,
    '🗺 *GPS Anchors*\n\n'
    + 'Each location needs one GPS point + radius for the *location* verification mode.\n\n'
    + '_Tap a location, then — standing AT that place (or with its point picked on the map) — share the location from Telegram._',
    rows);
}

async function promptGpsShare(bot, chatId, userId, location) {
  // TAG-1 — the position asked for here is the place's: a shop tag no longer waits for one.
  await require('./shopTagFlow').leaveTile(bot, chatId, userId, null, { sure: true });
  const session = sessionStore.get(userId) || { type: 'attendance_admin_flow' };
  session.type = 'attendance_admin_flow';
  session.step = 'await_gps_admin';
  session.gpsLocation = location;
  sessionStore.set(userId, session);
  await render(bot, chatId, userId,
    `🗺 *Set GPS anchor — ${location}*\n\n`
    + `Share the position now (📎 attach → Location, or the button below). `
    + `The default check radius is *${attendanceService.DEFAULT_GEOFENCE_M} m*.`,
    [[{ text: '❌ Cancel', callback_data: 'atd_adm:gps' }]]);
  await bot.sendMessage(chatId, '👇 Or use this button:', {
    reply_markup: {
      keyboard: [[{ text: '📡 Share this place\'s position', request_location: true }]],
      resize_keyboard: true, one_time_keyboard: true,
    },
  });
}

/** Admin location share (routed from the controller on msg.location). */
async function handleLocation(bot, msg) {
  const userId = String(msg.from.id);
  const chatId = msg.chat.id;
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'attendance_admin_flow' || session.step !== 'await_gps_admin') return false;
  if (!auth.isAdmin(userId)) return false;
  const { latitude: lat, longitude: lng } = msg.location || {};
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return true;
  const location = session.gpsLocation;
  await attendanceService.setLocationCoords(location, lat, lng);
  try {
    await auditLogRepo.append('attendance.gps_anchor_set', { location, lat, lng }, userId);
  } catch (_) {}
  session.step = null;
  delete session.gpsLocation;
  sessionStore.set(userId, session);
  await bot.sendMessage(chatId, `✅ GPS anchor saved for *${location}* (radius ${attendanceService.DEFAULT_GEOFENCE_M} m).`,
    { parse_mode: 'Markdown', reply_markup: { remove_keyboard: true } });
  await renderGpsList(bot, chatId, userId);
  return true;
}

// ---------------------------------------------------------------------------
// Required users picker (multi-select toggle)
// ---------------------------------------------------------------------------

async function renderRequiredPicker(bot, chatId, userId) {
  // Pull the active-user list AND the structured required-detail so we
  // can show clean counts that match reality (no more "7 / 3").
  let users = [];
  try { users = (await usersRepo.getAll()).filter((u) => String(u.status || 'active').trim().toLowerCase() === 'active'); }
  catch (e) { logger.warn(`renderRequiredPicker: users read failed: ${e.message}`); }
  users.sort((a, b) => (a.name || a.user_id).localeCompare(b.name || b.user_id));

  const { active: reqActive, ghost } = await attendanceService.getRequiredUsersDetailed();
  const requiredSet = new Set(reqActive.map((r) => r.id));

  const rows = [];
  if (!users.length) {
    rows.push([{ text: '_No active users — add some via Add Employee_', callback_data: 'atd_adm:noop' }]);
  } else {
    for (const u of users) {
      const isOn = requiredSet.has(String(u.user_id));
      const label = `${isOn ? '✅' : '⬜'} ${u.name || u.user_id}`;
      rows.push([{ text: label, callback_data: `atd_adm:req_toggle:${u.user_id}` }]);
    }
  }
  rows.push([{ text: '🔘 Clear all', callback_data: 'atd_adm:req_clear' }]);
  rows.push(backRow());

  const ghostNote = ghost.length
    ? `\n\n_⚠️ ${ghost.length} ghost ID(s) detected in your settings (left over from old tests or deactivated users). They'll auto-clean when you next toggle anyone or tap Clear all._`
    : '';

  await render(bot, chatId, userId,
    `🗓 *Attendance — Required Users*\n\n`
    + `_Currently required:_ *${requiredSet.size}* of *${users.length}* active employees.${ghostNote}\n\n`
    + `Tap a name to toggle. Required employees see the 📍 Mark Attendance tile in their menu (reminders will land here once the scheduler is enabled).`,
    rows,
  );
}

async function toggleRequired(bot, chatId, userId, targetId, queryId) {
  // DEPLOY-C1 diagnostic: log every step of the toggle so future
  // "tap does nothing" reports can be triaged from Railway logs alone.
  // Use service-level setRequiredUsers so ghosts get dropped silently on
  // every save. The picker reflects the cleaned list on its next render.
  const tag = `[atd_adm.toggle uid=${userId} target=${targetId}]`;
  const t0 = Date.now();
  try {
    logger.info(`${tag} start`);
    const { active: reqActive } = await attendanceService.getRequiredUsersDetailed();
    const tBefore = Date.now() - t0;
    const set = new Set(reqActive.map((r) => r.id));
    const id = String(targetId);
    const wasOn = set.has(id);
    if (wasOn) set.delete(id); else set.add(id);
    logger.info(`${tag} loaded=${reqActive.length} wasOn=${wasOn} → newSize=${set.size} (read ${tBefore}ms)`);

    const saveResult = await attendanceService.setRequiredUsers(Array.from(set));
    const tSave = Date.now() - t0;
    logger.info(`${tag} saved=${saveResult.saved.length} droppedGhosts=${saveResult.dropped.length} (cum ${tSave}ms)`);

    await renderRequiredPicker(bot, chatId, userId);
    const tDone = Date.now() - t0;
    logger.info(`${tag} ok total=${tDone}ms`);
  } catch (e) {
    const tErr = Date.now() - t0;
    logger.error(`${tag} FAILED after ${tErr}ms: ${e && e.message ? e.message : e}\n${e && e.stack ? e.stack : ''}`);
    // Make the failure visible to the user instead of dying silently.
    // Needs the REAL callback query id — answerCallbackQuery(undefined, …)
    // never displays anything.
    try {
      if (queryId) await bot.answerCallbackQuery(queryId, { text: `Toggle failed: ${e.message || 'unknown error'}`, show_alert: true });
    } catch (_) {}
    try {
      await bot.sendMessage(chatId,
        `⚠️ *Couldn't toggle attendance requirement*\n\nReason: \`${e.message || 'unknown'}\`\n\nThe error has been logged. You can retry, or contact support.`,
        { parse_mode: 'Markdown' });
    } catch (_) {}
  }
}

async function clearRequired(bot, chatId, userId) {
  await attendanceService.setRequiredUsers([]);
  await renderRequiredPicker(bot, chatId, userId);
}

// ---------------------------------------------------------------------------
// Locations editor
// ---------------------------------------------------------------------------

async function renderLocationsEditor(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  const rows = [];
  for (const loc of cfg.locations) {
    rows.push([
      { text: `📍 ${loc}`,            callback_data: 'atd_adm:noop' },
      { text: '🗑',                   callback_data: `atd_adm:loc_del:${encodeURIComponent(loc)}` },
    ]);
  }
  rows.push([{ text: '➕ Add location', callback_data: 'atd_adm:loc_add' }]);
  rows.push(backRow());
  await render(bot, chatId, userId,
    `🗓 *Attendance — Locations*\n\n`
    + `_Employees choose one of these when marking attendance._\n\n`
    + (cfg.locations.length ? '' : '_No locations yet. Tap ➕ to add the first one._'),
    rows,
  );
}

async function promptNewLocation(bot, chatId, userId) {
  const s = sessionStore.get(userId);
  s.step = 'await_location_new';
  sessionStore.set(userId, s);
  await render(bot, chatId, userId,
    `🗓 *Attendance — New Location*\n\n`
    + `Type the new location name (e.g. \`Kano Office\`, \`Idumota Store\`).\n\n`
    + `_Names should be 1–40 characters. Duplicates are silently ignored._`,
    // Back to the Locations editor this prompt was opened from, not the hub.
    [[{ text: '⬅ Back to Locations', callback_data: 'atd_adm:loc' }]],
  );
}

async function applyNewLocation(bot, chatId, userId, raw) {
  const name = String(raw || '').trim().slice(0, 40);
  if (!name) {
    await render(bot, chatId, userId, '⚠️ Empty name — try again.',
      [[{ text: '⬅ Back to Locations', callback_data: 'atd_adm:loc' }]]);
    return;
  }
  const cfg = await attendanceService.getConfig();
  if (cfg.locations.some((l) => l.toLowerCase() === name.toLowerCase())) {
    // Idempotent: show editor again with no change.
    // Session may have lazily expired during the awaits above — guard.
    const s = sessionStore.get(userId); if (!s) return; s.step = null; sessionStore.set(userId, s);
    await renderLocationsEditor(bot, chatId, userId);
    return;
  }
  cfg.locations.push(name);
  await attendanceService.setConfigKey(attendanceService.KEYS.LOCATIONS, cfg.locations.join(','));
  // Session may have lazily expired during the awaits above — guard.
  const s = sessionStore.get(userId); if (!s) return; s.step = null; sessionStore.set(userId, s);
  await renderLocationsEditor(bot, chatId, userId);
}

async function deleteLocation(bot, chatId, userId, name) {
  const cfg = await attendanceService.getConfig();
  const next = cfg.locations.filter((l) => l !== name);
  await attendanceService.setConfigKey(attendanceService.KEYS.LOCATIONS, next.join(','));
  await renderLocationsEditor(bot, chatId, userId);
}

// ---------------------------------------------------------------------------
// Time / timezone setters (free text input)
// ---------------------------------------------------------------------------

const TIME_LABELS = {
  reminder: { key: 'ATTENDANCE_REMINDER_TIME', title: 'Reminder Time',
    hint: 'When required employees who haven\'t logged yet get their first DM nudge.' },
  report:   { key: 'ATTENDANCE_REPORT_TIME', title: 'Report Time',
    hint: 'When the daily summary card is sent to admins.' },
  cutoff:   { key: 'ATTENDANCE_CUTOFF_TIME', title: 'Cutoff Time',
    hint: 'After this, missing entries are auto-marked `not_logged` so the next morning\'s report is clean.' },
};

async function promptTime(bot, chatId, userId, which) {
  const meta = TIME_LABELS[which];
  if (!meta) return;
  const cfg = await attendanceService.getConfig();
  const current = which === 'reminder' ? cfg.reminderTime
    : which === 'report' ? cfg.reportTime
      : cfg.cutoffTime;
  const s = sessionStore.get(userId);
  if (!s) return; // session lazily expired during the config await — bail
  s.step = `await_time:${which}`;
  sessionStore.set(userId, s);
  await render(bot, chatId, userId,
    `🗓 *${meta.title}*\n\n`
    + `Type the new time in 24-hour \`HH:MM\` format (e.g. \`09:00\`, \`22:30\`).\n\n`
    + `_Current:_ *${current}*\n_Hint:_ ${meta.hint}`,
    [backRow()],
  );
}

async function applyTime(bot, chatId, userId, which, raw) {
  const meta = TIME_LABELS[which];
  if (!meta) return;
  const cleaned = String(raw || '').trim();
  if (!TIME_RE.test(cleaned)) {
    await render(bot, chatId, userId,
      `⚠️ "${cleaned}" isn't a valid time. Use \`HH:MM\` 24-hour (e.g. \`09:00\`, \`22:30\`).`,
      [backRow()],
    );
    return;
  }
  await attendanceService.setConfigKey(meta.key, cleaned);
  // Session may have lazily expired during the awaits above — guard.
  const s = sessionStore.get(userId); if (!s) return; s.step = null; sessionStore.set(userId, s);
  await renderHub(bot, chatId, userId);
}

async function promptTimezone(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  const s = sessionStore.get(userId);
  if (!s) return; // session lazily expired during the config await — bail
  s.step = 'await_tz';
  sessionStore.set(userId, s);
  await render(bot, chatId, userId,
    `🗓 *Timezone*\n\n`
    + `Type the IANA timezone (e.g. \`Africa/Lagos\`, \`Asia/Karachi\`, \`Europe/London\`).\n\n`
    + `_Current:_ *${cfg.timezone}*\n\n`
    + `_If you pick an invalid one, attendance "today" math will silently fall back to UTC — pick carefully._`,
    [backRow()],
  );
}

async function applyTimezone(bot, chatId, userId, raw) {
  const tz = String(raw || '').trim();
  if (!TZ_RE.test(tz)) {
    await render(bot, chatId, userId,
      `⚠️ "${tz}" doesn't look like a valid timezone. Try \`Africa/Lagos\` shape.`,
      [backRow()],
    );
    return;
  }
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()); }
  catch (_) {
    await render(bot, chatId, userId,
      `⚠️ "${tz}" was rejected by the timezone library. Pick another.`,
      [backRow()],
    );
    return;
  }
  await attendanceService.setConfigKey(attendanceService.KEYS.TIMEZONE, tz);
  // Session may have lazily expired during the awaits above — guard.
  const s = sessionStore.get(userId); if (!s) return; s.step = null; sessionStore.set(userId, s);
  await renderHub(bot, chatId, userId);
}

// ---------------------------------------------------------------------------
// Working days toggle
// ---------------------------------------------------------------------------

async function renderWorkingDays(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  const sel = new Set(cfg.workingDays.map((d) => d.toLowerCase()));
  const rows = [];
  const halves = [WORK_DAYS.slice(0, 4), WORK_DAYS.slice(4)];
  for (const row of halves) {
    rows.push(row.map((d) => ({
      text: `${sel.has(d.toLowerCase()) ? '✅' : '⬜'} ${d}`,
      callback_data: `atd_adm:day:${d}`,
    })));
  }
  rows.push(backRow());
  await render(bot, chatId, userId,
    `🗓 *Attendance — Working Days*\n\n`
    + `Tap each day to toggle. Days that are NOT in this list are treated as off — no reminders, no auto-not-logged rows.`,
    rows,
  );
}

async function toggleDay(bot, chatId, userId, day) {
  if (!WORK_DAYS.includes(day)) return;
  const cfg = await attendanceService.getConfig();
  const sel = new Set(cfg.workingDays);
  if (sel.has(day)) sel.delete(day); else sel.add(day);
  // Persist in canonical Mon..Sun order for readability.
  const ordered = WORK_DAYS.filter((d) => sel.has(d));
  await attendanceService.setConfigKey(attendanceService.KEYS.WORKING_DAYS, ordered.join(','));
  await renderWorkingDays(bot, chatId, userId);
}

// ---------------------------------------------------------------------------
// Today's view (live)
// ---------------------------------------------------------------------------

async function renderToday(bot, chatId, userId) {
  // ATT-C2-LITE: use the ghost-aware detail so we only ever render rows
  // for real active users, and Present (X/Y) reflects intersected count.
  // Ghost IDs (smoke-test leftovers, deactivated users) are surfaced via
  // a banner + one-tap [🧹 Clean N ghost IDs now] button so the admin
  // can fix the settings without leaving the screen.
  const cfg = await attendanceService.getConfig();
  const { date, rows } = await attendanceService.getTodayAll(cfg.timezone);
  const loggedIds = new Set(rows.map((r) => r.telegram_id));
  const { active: reqActive, ghost } = await attendanceService.getRequiredUsersDetailed();

  const required = reqActive.map(({ id, user }) => ({ id, name: user.name || `User ${id.slice(-4)}` }));
  const present = required.filter((r) => loggedIds.has(r.id));
  const missing = required.filter((r) => !loggedIds.has(r.id));

  const fmtTime = (iso) => {
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: cfg.timezone, hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(iso));
    } catch (_) { return String(iso || '').slice(11, 16); }
  };

  // ATT-E1 — 📎 marks a row that carries evidence (a position fix and/or a
  // selfie), so the admin knows which names are worth tapping.
  const hasEvidence = (e) => !!(e && (e.geo || e.photo_file_id));
  const presentLines = present.length
    ? present.map((p) => {
        const e = rows.find((r) => r.telegram_id === p.id);
        const loc = e ? e.location : '?';
        const t = e ? fmtTime(e.logged_at) : '';
        const via = e && e.logged_via === 'admin' ? ' _(via admin)_' : '';
        const clip = hasEvidence(e) ? ' 📎' : '';
        return `  ✅ ${p.name} — ${loc} @ ${t}${via}${clip}`;
      }).join('\n')
    : '  _(no one yet)_';
  const missingLines = missing.length
    ? missing.map((m) => `  ⏳ ${m.name}`).join('\n')
    : '  _(everyone has logged)_';

  // Surface any ad-hoc logs from people who weren't on the required list
  // (e.g. admin marked someone on behalf who isn't required). Show them
  // under a separate section so they're not lost, but don't count them
  // toward Present (X/Y).
  let usersAll = [];
  try { usersAll = await usersRepo.getAll(); } catch (_) {}
  const usersById = new Map(usersAll.map((u) => [String(u.user_id), u]));
  const requiredSet = new Set(required.map((r) => r.id));
  const extras = rows.filter((r) => !requiredSet.has(r.telegram_id));
  const extrasLines = extras.length
    ? extras.map((e) => {
        const u = usersById.get(e.telegram_id);
        const name = (u && u.name) || `(unknown ${e.telegram_id.slice(-4)})`;
        return `  ✨ ${name} — ${e.location} @ ${fmtTime(e.logged_at)}`;
      }).join('\n')
    : '';

  const ghostBanner = ghost.length
    ? `\n\n⚠️ *${ghost.length} ghost ID(s)* in your Required-Users list don't match any active user. Tap below to clean them.`
    : '';

  const extrasSection = extras.length
    ? `\n\n*Also logged today (not on required list):*\n${extrasLines}`
    : '';

  const kb = [];
  // ATT-E1 — one chip per person who logged today; tapping opens their
  // evidence (how far from the site, and the selfie). Extras included:
  // an ad-hoc log is exactly the kind of entry worth inspecting.
  const chipFor = (id, name) => {
    const e = rows.find((r) => r.telegram_id === id);
    return { text: `${hasEvidence(e) ? '📎' : '👤'} ${name}`, callback_data: `atd_adm:ev:${id}` };
  };
  const evChips = [
    ...present.map((p) => chipFor(p.id, p.name)),
    ...extras.map((e) => {
      const u = usersById.get(e.telegram_id);
      return chipFor(e.telegram_id, (u && u.name) || `(unknown ${e.telegram_id.slice(-4)})`);
    }),
  ];
  for (let i = 0; i < evChips.length; i += 2) kb.push(evChips.slice(i, i + 2));
  if (ghost.length) {
    kb.push([{ text: `🧹 Clean ${ghost.length} ghost ID${ghost.length > 1 ? 's' : ''} now`, callback_data: 'atd_adm:clean_ghosts' }]);
  }
  // ATT-R1 — chase the missing: the audience's missing count (department
  // members + the Required list, the 09:00 nudge's people) and any chase
  // running right now.
  let chaseMissing = 0;
  try { chaseMissing = (await attendanceChase.missingNow()).length; } catch (_) { chaseMissing = 0; }
  const chasesLive = attendanceChase.liveChases(date).map(attendanceChase.summary);
  const chaseSection = chasesLive.length
    ? '\n\n' + chasesLive.map((c) => `📣 Chasing *${mdEsc(c.scopeLabel)}* · ${c.pending.length} pending`
      + (c.intervalMin ? ` · every ${c.intervalMin} min · next ${c.nextLabel}` : ' · once') + ` · until ${c.until}`).join('\n')
    : '';
  if (chaseMissing) kb.push([{ text: `📣 Chase the missing (${chaseMissing})`, callback_data: 'atd_adm:chase' }]);
  if (chasesLive.length) kb.push([{ text: `📣 Chase status (${chasesLive.length} live)`, callback_data: 'atd_adm:chase:st' }]);
  kb.push([{ text: '🔁 Refresh', callback_data: 'atd_adm:today' }]);
  kb.push(backRow());

  await render(bot, chatId, userId,
    `📊 *Attendance — ${fmtDate(date)}*\n\n`
    + `*Present (${present.length}/${required.length}):*\n${presentLines}\n\n`
    + `*Not yet logged (${missing.length}):*\n${missingLines}`
    + `${extrasSection}`
    + `${chaseSection}`
    + `${ghostBanner}\n\n`
    + `_Live view — refresh by re-opening._`,
    kb,
  );
}

/* ── ATT-R1: chase the missing (owner, 28-Oct-2026) ─────────────────── */
/**
 * "the admin can give a constant alert … to the departments or employee
 * group in a case where they don't mark the attendance … a button to mark
 * it now". Four screens on the admin's own card: who (everyone · a
 * department · picked people) → how often (once · every 30 · every 60
 * minutes, until the 🕒 Cutoff) → the chase starts and its status card
 * tracks marked / pending → ⏹ Stop. The cards, re-sends and ✅ flips live in
 * services/attendanceChase.js; nothing here touches the sheet.
 *
 *   atd_adm:chase        who?            atd_adm:chase:all      everyone missing
 *   atd_adm:chase:d:<i>  a department    atd_adm:chase:pp       pick people
 *   atd_adm:chase:t:<i>  tick a person   atd_adm:chase:go       picked → cadence
 *   atd_adm:chase:c:<n>  once (0) / 30 / 60 → start
 *   atd_adm:chase:st     status          atd_adm:chase:x:<id>   stop that chase
 */
function chaseState(userId) {
  const s = sessionStore.get(userId) || { type: 'attendance_admin_flow', step: null, flowMessageId: null };
  if (!s.chase) s.chase = { missing: [], depts: [], pick: [], targets: [], label: '' };
  return s;
}
const CHASE_END = {
  all_marked: 'everyone marked', cutoff: 'cutoff reached', stopped: 'stopped by an admin',
  superseded: 'replaced by a newer chase',
};

async function renderChaseScope(bot, chatId, userId) {
  const s = chaseState(userId);
  const cfg = await attendanceService.getConfig();
  const { date } = await attendanceService.getTodayAll(cfg.timezone);
  const missing = await attendanceChase.missingNow();
  const byDept = new Map();
  for (const m of missing) for (const d of m.departments) byDept.set(d, (byDept.get(d) || 0) + 1);
  const depts = [...byDept.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }));
  s.chase = { missing, depts, pick: [], targets: [], label: '' };
  sessionStore.set(userId, s);
  if (!missing.length) {
    await render(bot, chatId, userId,
      `📣 *Chase — who?*\n\n_Everyone required has marked for ${fmtDate(date)} — nobody to chase._`,
      [[{ text: '⬅ Today', callback_data: 'atd_adm:today' }], backRow()]);
    return;
  }
  const kb = [[{ text: `👥 Everyone missing (${missing.length})`, callback_data: 'atd_adm:chase:all' }]];
  for (let i = 0; i < depts.length; i += 2) {
    const chip = (j) => ({ text: `🏭 ${depts[j].name} (${depts[j].count})`, callback_data: `atd_adm:chase:d:${j}` });
    const row = [chip(i)];
    if (depts[i + 1]) row.push(chip(i + 1));
    kb.push(row);
  }
  kb.push([{ text: '👤 Pick people', callback_data: 'atd_adm:chase:pp' }]);
  kb.push([{ text: '⬅ Today', callback_data: 'atd_adm:today' }]);
  const names = missing.map((m) => `  ⏳ ${mdEsc(m.name)}`).join('\n');
  await render(bot, chatId, userId,
    `📣 *Chase — who?*\n⏳ ${missing.length} not marked · ${fmtDate(date)} · deadline was ${cfg.deadlineTime || '09:30'}\n\n${names}`,
    kb);
}

async function renderChasePeople(bot, chatId, userId) {
  const s = chaseState(userId);
  const { missing, pick } = s.chase;
  if (!missing.length) { await renderChaseScope(bot, chatId, userId); return; }
  const kb = [];
  for (let i = 0; i < missing.length; i += 2) {
    const chip = (j) => ({ text: `${pick.includes(missing[j].id) ? '☑' : '☐'} ${missing[j].name}`, callback_data: `atd_adm:chase:t:${j}` });
    const row = [chip(i)];
    if (missing[i + 1]) row.push(chip(i + 1));
    kb.push(row);
  }
  if (pick.length) kb.push([{ text: `✅ Continue (${pick.length})`, callback_data: 'atd_adm:chase:go' }]);
  kb.push([{ text: '⬅ Back', callback_data: 'atd_adm:chase' }]);
  await render(bot, chatId, userId,
    `📣 *Chase — pick people*\nTap a name to tick it · ${pick.length} picked`, kb);
}

async function renderChaseCadence(bot, chatId, userId) {
  const s = chaseState(userId);
  const { targets, label } = s.chase;
  if (!targets.length) { await renderChaseScope(bot, chatId, userId); return; }
  const cfg = await attendanceService.getConfig();
  const until = cfg.cutoffTime || '23:59';
  const names = targets.map((t) => `  ⏳ ${mdEsc(t.name)}`).join('\n');
  await render(bot, chatId, userId,
    `📣 *Chase ${mdEsc(label)}* — how often?\n\n${names}\n\n_Each person holds one live card; it flips to ✅ the moment they mark._`,
    [
      [{ text: '🔔 Once, now', callback_data: 'atd_adm:chase:c:0' }],
      [{ text: `🔁 Every 30 min until ${until}`, callback_data: 'atd_adm:chase:c:30' }],
      [{ text: `🔁 Every 60 min until ${until}`, callback_data: 'atd_adm:chase:c:60' }],
      [{ text: '⬅ Back', callback_data: 'atd_adm:chase' }],
    ]);
}

async function renderChaseStatus(bot, chatId, userId, note = '') {
  const cfg = await attendanceService.getConfig();
  const { date } = await attendanceService.getTodayAll(cfg.timezone);
  const live = attendanceChase.liveChases(date).map(attendanceChase.summary);
  const shown = live.length ? live : [attendanceChase.summary(attendanceChase.lastEnded(date))].filter(Boolean);
  const kb = [];
  let text = `📣 *Chase — ${fmtDate(date)}*${note ? `\n${note}` : ''}\n`;
  if (!shown.length) text += '\n_No chase today yet._';
  for (const c of shown) {
    const cadence = c.intervalMin ? `every ${c.intervalMin} min until ${c.until}` : 'once';
    text += `\n${c.live ? '📣 *Chasing' : '🏁 *Chased'} ${mdEsc(c.scopeLabel)}* · ${c.total} people · ${cadence}`
      + (c.auto ? ' · automatic' : '') + (c.live ? '' : ` · ended: ${CHASE_END[c.endedReason] || c.endedReason}`) + '\n';
    for (const m of c.marked) text += `  ✅ ${mdEsc(m.name)} · marked ${m.at}\n`;
    for (const p of c.pending) {
      const nth = p.sent ? `${attendanceChase._internals.ordinal(p.sent)} reminder ${p.lastAt}` : 'not reached';
      text += `  ⏳ ${mdEsc(p.name)} · ${nth}${p.failed ? ' · ⚠️ DM failed' : ''}\n`;
    }
    if (c.live && c.nextLabel && c.pending.length) text += `  Next at ${c.nextLabel}\n`;
    if (c.live) kb.push([{ text: `⏹ Stop ${c.scopeLabel}`.slice(0, 60), callback_data: `atd_adm:chase:x:${c.id}` }]);
  }
  kb.push([{ text: '🔁 Refresh', callback_data: 'atd_adm:chase:st' }, { text: '⬅ Today', callback_data: 'atd_adm:today' }]);
  await render(bot, chatId, userId, text.trimEnd(), kb);
}

async function handleChaseCallback(bot, chatId, userId, data) {
  if (data === 'atd_adm:chase')    { await renderChaseScope(bot, chatId, userId); return true; }
  if (data === 'atd_adm:chase:st') { await renderChaseStatus(bot, chatId, userId); return true; }
  if (data === 'atd_adm:chase:pp') { await renderChasePeople(bot, chatId, userId); return true; }
  const s = chaseState(userId);
  if (data === 'atd_adm:chase:all') {
    s.chase.targets = s.chase.missing.slice();
    s.chase.label = `Everyone missing (${s.chase.targets.length})`;
    sessionStore.set(userId, s);
    await renderChaseCadence(bot, chatId, userId);
    return true;
  }
  if (data.startsWith('atd_adm:chase:d:')) {
    const d = s.chase.depts[Number(data.slice('atd_adm:chase:d:'.length))];
    if (!d) { await renderChaseScope(bot, chatId, userId); return true; }
    s.chase.targets = s.chase.missing.filter((m) => m.departments.includes(d.name));
    s.chase.label = `${d.name} (${s.chase.targets.length})`;
    sessionStore.set(userId, s);
    await renderChaseCadence(bot, chatId, userId);
    return true;
  }
  if (data.startsWith('atd_adm:chase:t:')) {
    const m = s.chase.missing[Number(data.slice('atd_adm:chase:t:'.length))];
    if (m) {
      s.chase.pick = s.chase.pick.includes(m.id) ? s.chase.pick.filter((id) => id !== m.id) : [...s.chase.pick, m.id];
      sessionStore.set(userId, s);
    }
    await renderChasePeople(bot, chatId, userId);
    return true;
  }
  if (data === 'atd_adm:chase:go') {
    s.chase.targets = s.chase.missing.filter((m) => s.chase.pick.includes(m.id));
    const names = s.chase.targets.map((t) => t.name);
    s.chase.label = names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
    sessionStore.set(userId, s);
    await renderChaseCadence(bot, chatId, userId);
    return true;
  }
  if (data.startsWith('atd_adm:chase:c:')) {
    const intervalMin = Number(data.slice('atd_adm:chase:c:'.length)) || 0;
    const r = await attendanceChase.startChase(bot, {
      by: userId, targets: s.chase.targets, scopeLabel: s.chase.label, intervalMin,
    });
    s.chase = { missing: [], depts: [], pick: [], targets: [], label: '' };
    sessionStore.set(userId, s);
    const note = r.ok
      ? `✅ Sent to ${r.chase.targets.size} — ${intervalMin ? `again every ${intervalMin} min until ${r.chase.until}` : 'once'}.`
      : (r.reason === 'nobody_missing' ? '_Everyone in that group has marked already — nothing sent._' : '⚠️ _Could not start the chase — try again._');
    await renderChaseStatus(bot, chatId, userId, note);
    return true;
  }
  if (data.startsWith('atd_adm:chase:x:')) {
    const stopped = attendanceChase.stopChase(data.slice('atd_adm:chase:x:'.length), userId);
    await renderChaseStatus(bot, chatId, userId, stopped ? '⏹ _Chase stopped — pending people keep their last card._' : '');
    return true;
  }
  return false;
}

/* ── ATT-E1: one person's evidence for today (owner, 03-Aug) ────────── */

/**
 * How far the person was from the place they marked attendance for.
 *
 * The owner's rule: raw coordinates are meaningless to read, so this card
 * NEVER prints a lat/lng. It answers the only question that matters —
 * how close were they to the destined location, and were they inside its
 * fence. `distance_m` is written at capture time when that location has a
 * GPS anchor; without an anchor there is nothing to measure against and we
 * say exactly that rather than implying a pass.
 */
function proximityLine(entry, anchorInfo) {
  if (!entry.geo) {
    return '📡 _No position recorded_ — location verification was off for this check-in.';
  }
  const d = Number(entry.distance_m);
  if (!entry.distance_m || !Number.isFinite(d)) {
    return `📡 Position shared, but *${entry.location}* has no GPS anchor set — `
      + 'nothing to measure the distance against. Set one in 🗺 GPS Anchors.';
  }
  const radius = anchorInfo && Number(anchorInfo.radiusM);
  // Round on the integer metres, not on a binary float: (1450/1000).toFixed(1)
  // reads 1.4 because 1.45 is stored just under the halfway point.
  const pretty = d >= 1000 ? `${Math.round(d / 100) / 10} km` : `${Math.round(d)} m`;
  if (!Number.isFinite(radius)) return `📏 *${pretty}* from ${entry.location}`;
  return d <= radius
    ? `📏 *${pretty}* from ${entry.location} — inside the ${radius} m fence ✅`
    : `📏 *${pretty}* from ${entry.location} — OUTSIDE the ${radius} m fence ⚠️`;
}

/** Render one person's attendance evidence for today. */
async function renderEvidence(bot, chatId, userId, telegramId) {
  const cfg = await attendanceService.getConfig();
  const { date } = await attendanceService.getTodayAll(cfg.timezone);
  let entry = null;
  try { entry = await attendanceRepo.findByDateUser(date, telegramId); } catch (_) { entry = null; }

  let name = `User ${String(telegramId).slice(-4)}`;
  try {
    const u = (await usersRepo.getAll()).find((x) => String(x.user_id) === String(telegramId));
    if (u && u.name) name = u.name;
  } catch (_) { /* name is cosmetic */ }

  const back = [{ text: '⬅ Back to today', callback_data: 'atd_adm:today' }];
  if (!entry) {
    await render(bot, chatId, userId,
      `👤 *${name}* — ${fmtDate(date)}\n\n_No attendance record found for today._`,
      [back, backRow()]);
    return;
  }

  const fmtTime = (iso) => {
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: cfg.timezone, hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(iso));
    } catch (_) { return String(iso).slice(11, 16); }
  };
  const anchorInfo = attendanceService.coordsFor(cfg, entry.location);
  const via = entry.logged_via === 'admin'
    ? `✍️ Marked by admin${entry.marked_by ? ` (${entry.marked_by})` : ''}`
    : '🙋 Marked by themselves';

  const body = `👤 *${name}* — ${fmtDate(date)}\n`
    + `✅ ${entry.status || 'present'} · *${entry.location}* · ${fmtTime(entry.logged_at)}\n`
    + `${via}\n\n`
    + `${proximityLine(entry, anchorInfo)}\n`
    + (entry.photo_file_id ? '📷 Selfie attached' : '📷 _No selfie on this check-in_');

  const kb = [];
  if (entry.photo_file_id) kb.push([{ text: '📷 View selfie', callback_data: `atd_adm:sel:${telegramId}` }]);
  kb.push(back);
  kb.push(backRow());
  await render(bot, chatId, userId, body, kb);
}

/** ATT-E1 — deliver the selfie as an EPHEMERAL view (swept on the next tap). */
async function sendSelfie(bot, chatId, userId, telegramId) {
  const cfg = await attendanceService.getConfig();
  const { date } = await attendanceService.getTodayAll(cfg.timezone);
  let entry = null;
  try { entry = await attendanceRepo.findByDateUser(date, telegramId); } catch (_) { entry = null; }
  if (!entry || !entry.photo_file_id) return;
  try {
    const sent = await bot.sendPhoto(chatId, entry.photo_file_id, {
      caption: `📷 ${entry.employee_name || telegramId} — ${entry.location} · ${fmtDate(date)}`,
    });
    if (sent && sent.message_id) {
      require('../services/ephemeralDocs').track(bot, String(userId), chatId, sent.message_id);
    }
  } catch (e) {
    logger.warn(`attendanceAdmin: selfie send failed: ${e.message}`);
    await bot.sendMessage(chatId,
      '⚠️ Telegram could not return that selfie — the file may have expired on their side.')
      .catch(() => {});
  }
}

async function cleanGhostsNow(bot, chatId, userId) {
  // One-tap purge: keep the active-only IDs, drop all ghosts in a single
  // setRequiredUsers() call (which emits an audit row). Then re-render
  // Today so the admin sees clean counts immediately.
  const { active } = await attendanceService.getRequiredUsersDetailed();
  await attendanceService.setRequiredUsers(active.map((r) => r.id));
  await renderToday(bot, chatId, userId);
}

// ---------------------------------------------------------------------------
// Mark on Behalf
// ---------------------------------------------------------------------------

async function renderBehalfPickUser(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  const { rows: logged } = await attendanceService.getTodayAll(cfg.timezone);
  const loggedIds = new Set(logged.map((r) => r.telegram_id));
  let users = [];
  try { users = (await usersRepo.getAll()).filter((u) => String(u.status || 'active').trim().toLowerCase() === 'active'); }
  catch (_) {}
  const candidates = users.filter((u) => cfg.requiredUsers.includes(String(u.user_id)) && !loggedIds.has(String(u.user_id)));
  candidates.sort((a, b) => (a.name || a.user_id).localeCompare(b.name || b.user_id));
  const rows = [];
  if (!candidates.length) {
    rows.push([{ text: '_Everyone required has already logged today_', callback_data: 'atd_adm:noop' }]);
  } else {
    for (const u of candidates) {
      rows.push([{ text: `👤 ${u.name || u.user_id}`, callback_data: `atd_adm:behalf_pick:${u.user_id}` }]);
    }
  }
  rows.push(backRow());
  await render(bot, chatId, userId,
    `✍️ *Mark on Behalf — Pick User*\n\n`
    + `Choose the user you want to mark present. Their entry will be logged as *via admin* (audited).`,
    rows,
  );
}

async function renderBehalfPickLocation(bot, chatId, userId) {
  const cfg = await attendanceService.getConfig();
  const s = sessionStore.get(userId);
  const target = s && s.behalfTarget;
  if (!target) { await renderBehalfPickUser(bot, chatId, userId); return; }
  const rows = [];
  for (let i = 0; i < cfg.locations.length; i += 2) {
    const a = cfg.locations[i], b = cfg.locations[i + 1];
    const row = [{ text: `📍 ${a}`, callback_data: `atd_adm:behalf_loc:${encodeURIComponent(a)}` }];
    if (b) row.push({ text: `📍 ${b}`, callback_data: `atd_adm:behalf_loc:${encodeURIComponent(b)}` });
    rows.push(row);
  }
  rows.push([{ text: '⬅ Pick another user', callback_data: 'atd_adm:behalf' }]);
  rows.push(backRow());
  await render(bot, chatId, userId,
    `✍️ *Mark on Behalf — Pick Location*\n\n`
    + `For: *${target.name}* (\`${target.telegram_id}\`)\n\n`
    + `_Logged as via_admin, audited._`,
    rows,
  );
}

async function applyBehalf(bot, chatId, userId, location) {
  const s = sessionStore.get(userId);
  const target = s && s.behalfTarget;
  if (!target) { await renderBehalfPickUser(bot, chatId, userId); return; }
  // ATT-V1 — same guard as the employee flow: a sheet error must become a
  // card, not an exception that dies in the webhook.
  let result;
  try {
    result = await attendanceService.markPresent({
      telegramId: target.telegram_id,
      name: target.name,
      location,
      adminUserId: userId,
    });
  } catch (e) {
    logger.error(`attendance mark-on-behalf crashed for ${target.telegram_id}: ${e.message}`);
    result = { ok: false, reason: 'write_failed', error: e.message };
  }

  // ATT-V2 — alert the OTHER admins; this one is looking at the error.
  if (!result.ok || result.verified === false) {
    const { alertAdmins } = require('../services/attendanceAlerts');
    await alertAdmins(bot, {
      reason: result.ok ? 'unverified' : 'write_failed',
      employee: target.name,
      date: (result.entry && result.entry.date) || '',
      location,
      error: result.error || '',
      excludeUserId: userId,
    });
  }

  if (!result.ok) {
    await render(bot, chatId, userId,
      `⚠️ Could not mark ${target.name}: ${result.reason === 'write_failed' ? 'the record could not be saved' : (result.reason || 'unknown')}.\n\n`
      + `🔴 *They are NOT marked.*`,
      [backRow()],
    );
    return;
  }
  if (result.verified === false) {
    await render(bot, chatId, userId,
      `⚠️ *Marked ${target.name} — needs checking*\n\n`
      + `Saved, but I could not read it back to confirm. Reports may miss it.`,
      [backRow()],
    );
    return;
  }
  s.behalfTarget = null;
  sessionStore.set(userId, s);
  await render(bot, chatId, userId,
    `✅ *Marked Present on Behalf*\n\n`
    + `*${target.name}* (\`${target.telegram_id}\`) — *${location}*\n`
    + `${result.alreadyLogged ? '_(They had already logged; no change.)_' : '_Logged + audit trail stamped._'}`,
    [
      [{ text: '✍️ Mark another', callback_data: 'atd_adm:behalf' }],
      backRow(),
    ],
  );
  // ATT-N1 — the other admins hear it too, with who marked it.
  await require('../services/attendanceNotify').notifyMarked(bot, {
    entry: result.entry, alreadyLogged: result.alreadyLogged, verified: result.verified,
    markedById: userId, excludeUserId: userId,
  });
  await require('../services/attendanceChase').onMarked(bot, target.telegram_id, { loggedAt: result.entry.logged_at });
}

// ---------------------------------------------------------------------------
// Text input dispatcher (free-text steps only)
// ---------------------------------------------------------------------------

async function handleText(bot, msg) {
  const userId = String(msg.from.id);
  const s = sessionStore.get(userId);
  if (!s || s.type !== 'attendance_admin_flow' || !s.step) return false;
  const chatId = msg.chat.id;
  const raw = (msg.text || '').trim();
  if (!raw) return false;
  if (s.step.startsWith('await_time:')) {
    const which = s.step.slice('await_time:'.length);
    await applyTime(bot, chatId, userId, which, raw);
    return true;
  }
  if (s.step === 'await_tz') {
    await applyTimezone(bot, chatId, userId, raw);
    return true;
  }
  if (s.step === 'await_location_new') {
    await applyNewLocation(bot, chatId, userId, raw);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Callback dispatcher — atd_adm:*
// ---------------------------------------------------------------------------

async function handleCallback(bot, query) {
  const userId = String(query.from.id);
  const data = query.data || '';
  if (!data.startsWith('atd_adm:')) return false;
  // DEPLOY-C1 diagnostic — log every atd_adm tap so we can correlate
  // user-reported "tap does nothing" with what the server actually saw.
  logger.info(`[atd_adm.dispatch uid=${userId}] data="${data}"`);
  if (!auth.isAdmin(userId)) {
    logger.warn(`[atd_adm.dispatch uid=${userId}] rejected: not admin`);
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  const chatId = query.message.chat.id;
  await bot.answerCallbackQuery(query.id).catch(() => {});
  // ATT-E1/TRF-9b — a delivered selfie is a peek, not a chat resident: any
  // admin tap sweeps it (the sel: tap included, so re-viewing REPLACES).
  try { await require('../services/ephemeralDocs').sweep(bot, userId); } catch (_) { /* viewer state only */ }
  // Make sure we always have OUR session — seed one when none exists (menu
  // entry without a fresh start() call), and ALSO take over when a FOREIGN
  // session type is live (verified repro: an employee attendance_flow session
  // left behind made the admin render edit the EMPLOYEE card via its anchor).
  // Anchor on the tapped message so renders edit the admin card.
  const existing = sessionStore.get(userId);
  if (!existing || existing.type !== 'attendance_admin_flow') {
    sessionStore.set(userId, {
      type: 'attendance_admin_flow', step: null,
      flowMessageId: query.message.message_id,
      behalfTarget: null,
      // Admin config sessions are long-lived; default 5-min TTL expired
      // mid-configuration.
      ttlMs: 30 * 60 * 1000,
    });
  }

  if (data === 'atd_adm:home')   { const s = sessionStore.get(userId); s.step = null; s.behalfTarget = null; sessionStore.set(userId, s); await renderHub(bot, chatId, userId); return true; }
  if (data === 'atd_adm:noop')   { return true; }
  if (data === 'atd_adm:req')    { await renderRequiredPicker(bot, chatId, userId); return true; }
  if (data === 'atd_adm:loc')    { await renderLocationsEditor(bot, chatId, userId); return true; }
  if (data === 'atd_adm:days')   { await renderWorkingDays(bot, chatId, userId); return true; }
  if (data === 'atd_adm:today')  { await renderToday(bot, chatId, userId); return true; }
  // ATT-R1 — chase the missing (who → how often → status → stop).
  if (data === 'atd_adm:chase' || data.startsWith('atd_adm:chase:')) {
    if (await handleChaseCallback(bot, chatId, userId, data)) return true;
  }
  // ATT-E1 — per-person evidence + the selfie as an ephemeral view.
  if (data.startsWith('atd_adm:ev:')) {
    await renderEvidence(bot, chatId, userId, data.slice('atd_adm:ev:'.length));
    return true;
  }
  if (data.startsWith('atd_adm:sel:')) {
    await sendSelfie(bot, chatId, userId, data.slice('atd_adm:sel:'.length));
    return true;
  }
  if (data === 'atd_adm:verify') { await renderVerify(bot, chatId, userId); return true; }
  if (data.startsWith('atd_adm:verify_set:')) { await applyVerifyMode(bot, chatId, userId, data.slice('atd_adm:verify_set:'.length)); return true; }
  if (data === 'atd_adm:gps')    {
    // Also the Cancel target of the GPS share prompt — clear that pending
    // step (and its reply keyboard) so a later location message isn't
    // swallowed as a GPS anchor.
    const s = sessionStore.get(userId);
    if (s && s.step === 'await_gps_admin') {
      s.step = null; s.gpsLocation = null; sessionStore.set(userId, s);
      try { await bot.sendMessage(chatId, 'Cancelled.', { reply_markup: { remove_keyboard: true } }); } catch (_) { /* ignore */ }
    }
    await renderGpsList(bot, chatId, userId); return true;
  }
  if (data.startsWith('atd_adm:gps_set:')) { await promptGpsShare(bot, chatId, userId, decodeURIComponent(data.slice('atd_adm:gps_set:'.length))); return true; }
  if (data === 'atd_adm:clean_ghosts') { await cleanGhostsNow(bot, chatId, userId); return true; }
  if (data === 'atd_adm:behalf') { const s = sessionStore.get(userId); s.behalfTarget = null; sessionStore.set(userId, s); await renderBehalfPickUser(bot, chatId, userId); return true; }
  if (data === 'atd_adm:tz')     { await promptTimezone(bot, chatId, userId); return true; }
  if (data === 'atd_adm:loc_add'){ await promptNewLocation(bot, chatId, userId); return true; }
  if (data === 'atd_adm:req_clear') { await clearRequired(bot, chatId, userId); return true; }

  if (data.startsWith('atd_adm:time:')) {
    const which = data.slice('atd_adm:time:'.length);
    await promptTime(bot, chatId, userId, which);
    return true;
  }
  if (data.startsWith('atd_adm:req_toggle:')) {
    const id = data.slice('atd_adm:req_toggle:'.length);
    await toggleRequired(bot, chatId, userId, id, query.id);
    return true;
  }
  if (data.startsWith('atd_adm:loc_del:')) {
    const name = decodeURIComponent(data.slice('atd_adm:loc_del:'.length));
    await deleteLocation(bot, chatId, userId, name);
    return true;
  }
  if (data.startsWith('atd_adm:day:')) {
    const d = data.slice('atd_adm:day:'.length);
    await toggleDay(bot, chatId, userId, d);
    return true;
  }
  if (data.startsWith('atd_adm:behalf_pick:')) {
    const id = data.slice('atd_adm:behalf_pick:'.length);
    let target = null;
    try {
      const u = await usersRepo.findByUserId(id);
      if (u) target = { telegram_id: String(u.user_id), name: u.name || String(u.user_id) };
    } catch (_) {}
    if (!target) target = { telegram_id: String(id), name: String(id) };
    const s = sessionStore.get(userId);
    if (!s) return true; // session lazily expired during the lookup await
    s.behalfTarget = target;
    sessionStore.set(userId, s);
    await renderBehalfPickLocation(bot, chatId, userId);
    return true;
  }
  if (data.startsWith('atd_adm:behalf_loc:')) {
    const loc = decodeURIComponent(data.slice('atd_adm:behalf_loc:'.length));
    await applyBehalf(bot, chatId, userId, loc);
    return true;
  }

  return false;
}

module.exports = {
  start,
  handleText,
  handleCallback,
  handleLocation,
  _internals: { TIME_RE, WORK_DAYS },
};
