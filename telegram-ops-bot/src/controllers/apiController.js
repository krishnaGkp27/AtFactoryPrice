/**
 * REST API for admin: settings (risk thresholds) so AtFactoryPrice admin page can read/update.
 */

const settingsRepository = require('../repositories/settingsRepository');
const { todayInLagos, lagosDayPlus, normDay } = require('../utils/dates');
const config = require('../config');
const logger = require('../utils/logger');
const fmtDate = require('../utils/formatDate');

/**
 * Log an API failure server-side with route context.
 *
 * Every handler in this file previously caught and returned WITHOUT logging,
 * so a failing endpoint left no diagnostic trail at all — the three EXT-1
 * customer endpoints swallowed the error completely. This only adds a log
 * line: response status and body are deliberately left untouched so the
 * admin page and the customer ledger app keep their exact contract.
 *
 * @param {string} route e.g. 'GET /api/ext/ledger'
 * @param {Error|unknown} e the caught error
 */
function logApiError(route, e) {
  logger.error(`api ${route}: ${(e && e.message) || e}`);
}

/**
 * SEC-P1 (H5): the ONLY accepted credential for the settings API is
 * BOT_API_KEY, presented via the `X-API-Key` header (or `?apiKey=`). The
 * previous `X-Telegram-User-Id` + `isAdmin()` path was removed because a
 * Telegram numeric ID is not a secret — anyone who knew an admin's ID could
 * change RISK_THRESHOLD / LOW_STOCK_THRESHOLD, and permissive CORS let a
 * webpage do it from a victim's browser.
 *
 * @param {import('express').Request} req
 * @returns {boolean} true when the request carries the configured key.
 */
function hasValidApiKey(req) {
  if (!config.botApiKey) return false;
  const apiKey = req.headers['x-api-key'] || req.query.apiKey;
  return apiKey === config.botApiKey;
}

async function getSettings(req, res) {
  // Reads are gated by the key only when one is configured. This keeps
  // back-compat for deployments that expose read-only thresholds without a
  // key, while writes (below) are always key-gated.
  if (config.botApiKey && !hasValidApiKey(req)) {
    return res.status(403).json({ ok: false, error: 'Invalid or missing X-API-Key.' });
  }
  try {
    const settings = await settingsRepository.getAll();
    const riskThreshold = Number(settings.RISK_THRESHOLD) || config.risk.defaultDeductionLimit;
    const lowStockThreshold = Number(settings.LOW_STOCK_THRESHOLD) || config.risk.defaultLowStockThreshold;
    res.json({
      ok: true,
      riskThreshold,
      lowStockThreshold,
      currency: config.currency,
    });
  } catch (e) {
    logApiError('GET /api/settings', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

async function updateSettings(req, res) {
  if (!config.botApiKey) {
    return res.status(503).json({ ok: false, error: 'Settings API is disabled: server has no BOT_API_KEY configured.' });
  }
  if (!hasValidApiKey(req)) {
    return res.status(403).json({ ok: false, error: 'Invalid or missing X-API-Key.' });
  }
  const { riskThreshold, lowStockThreshold } = req.body || {};
  try {
    if (riskThreshold != null) await settingsRepository.set('RISK_THRESHOLD', Number(riskThreshold));
    if (lowStockThreshold != null) await settingsRepository.set('LOW_STOCK_THRESHOLD', Number(lowStockThreshold));
    const settings = await settingsRepository.getAll();
    res.json({
      ok: true,
      riskThreshold: Number(settings.RISK_THRESHOLD) || config.risk.defaultDeductionLimit,
      lowStockThreshold: Number(settings.LOW_STOCK_THRESHOLD) || config.risk.defaultLowStockThreshold,
    });
  } catch (e) {
    logApiError('POST /api/settings', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

// ---------------------------------------------------------------------------
// ANL-1 — read-only usage analytics (specs/ANL-1_USAGE_ANALYTICS.md §5).
// Unlike getSettings, these are ALWAYS key-gated: no key configured → 503,
// wrong/missing key → 403. Reads come from usage_daily rollups only (D4).
// ---------------------------------------------------------------------------

function analyticsGate(req, res) {
  if (!config.botApiKey) {
    res.status(503).json({ ok: false, error: 'Analytics API is disabled: server has no BOT_API_KEY configured.' });
    return false;
  }
  if (!hasValidApiKey(req)) {
    res.status(403).json({ ok: false, error: 'Invalid or missing X-API-Key.' });
    return false;
  }
  const postgresPool = require('../db/postgresPool');
  if (!postgresPool.isEnabled() || !config.analytics.enabled) {
    res.status(503).json({ ok: false, error: 'Analytics is not enabled on this server (ANALYTICS_ENABLED / DATABASE_URL).' });
    return false;
  }
  return true;
}

function clampDays(raw, dflt, max) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return dflt;
  return Math.min(n, max);
}

/** GET /api/analytics/summary?days=30 — per-feature totals + daily series. */
async function getAnalyticsSummary(req, res) {
  if (!analyticsGate(req, res)) return;
  const postgresPool = require('../db/postgresPool');
  const days = clampDays(req.query.days, 30, 365);
  try {
    const features = await postgresPool.query(
      `SELECT feature,
              SUM(starts)::int AS starts,
              SUM(completions)::int AS completions,
              SUM(abandons)::int AS abandons,
              SUM(errors)::int AS errors,
              MAX(unique_users)::int AS peak_daily_users,
              (percentile_cont(0.5) WITHIN GROUP (ORDER BY p50_duration_ms) FILTER (WHERE p50_duration_ms IS NOT NULL))::int AS p50_duration_ms,
              (percentile_cont(0.5) WITHIN GROUP (ORDER BY p50_steps) FILTER (WHERE p50_steps IS NOT NULL))::int AS p50_steps
       FROM usage_daily
       WHERE role = '*' AND day >= CURRENT_DATE - $1::int
       GROUP BY feature
       ORDER BY starts DESC`,
      [days],
    );
    const series = await postgresPool.query(
      `SELECT day, SUM(starts)::int AS starts, SUM(completions)::int AS completions
       FROM usage_daily WHERE role = '*' AND day >= CURRENT_DATE - $1::int
       GROUP BY day ORDER BY day`,
      [days],
    );
    res.json({ ok: true, days, features: features.rows, series: series.rows });
  } catch (e) {
    logApiError('GET /api/analytics/summary', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/** GET /api/analytics/feature/:code?days=90 — per-day rows incl. role split. */
async function getAnalyticsFeature(req, res) {
  if (!analyticsGate(req, res)) return;
  const postgresPool = require('../db/postgresPool');
  const days = clampDays(req.query.days, 90, 365);
  const code = String(req.params.code || '').slice(0, 64);
  try {
    const rows = await postgresPool.query(
      `SELECT day, role, starts, completions, abandons, errors, unique_users, p50_duration_ms, p50_steps
       FROM usage_daily
       WHERE feature = $1 AND day >= CURRENT_DATE - $2::int
       ORDER BY day, role`,
      [code, days],
    );
    res.json({ ok: true, feature: code, days, rows: rows.rows });
  } catch (e) {
    logApiError('GET /api/analytics/feature', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/**
 * SHR-1 — share-link numbers for the admin page. Key-gated like the ANL-1
 * endpoints, but gated on DATABASE_URL only (share events are product data;
 * ANALYTICS_ENABLED does not apply — see specs/SHR-1_SHARE_TRACKING.md).
 * GET /api/analytics/shares?days=30
 */
async function getShareAnalytics(req, res) {
  if (!config.botApiKey) {
    return res.status(503).json({ ok: false, error: 'Analytics API is disabled: server has no BOT_API_KEY configured.' });
  }
  if (!hasValidApiKey(req)) {
    return res.status(403).json({ ok: false, error: 'Invalid or missing X-API-Key.' });
  }
  const shareTrackService = require('../services/shareTrackService');
  if (!shareTrackService.isEnabled()) {
    return res.status(503).json({ ok: false, error: 'Share tracking needs DATABASE_URL (Railway Postgres) on the server.' });
  }
  try {
    const out = await shareTrackService.summary(clampDays(req.query.days, 30, 365));
    res.json({ ok: true, ...out });
  } catch (e) {
    logApiError('GET /api/analytics/shares', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/**
 * CNET-1c — the whole contact network in ONE payload for the website
 * dashboard (spec §7): nodes, subordinate edges, and buyers grouped by
 * DCAT-1 category. Always key-gated (commercially sensitive data), same
 * contract as the analytics endpoints: 503 without a configured key,
 * 403 on a wrong/missing key. The dashboard filters client-side, so no
 * per-keystroke endpoint is needed.
 */
async function getContactsGraph(req, res) {
  if (!config.botApiKey) {
    return res.status(503).json({ ok: false, error: 'Contacts API is disabled: server has no BOT_API_KEY configured.' });
  }
  if (!hasValidApiKey(req)) {
    return res.status(403).json({ ok: false, error: 'Invalid or missing X-API-Key.' });
  }
  try {
    const contactGraph = require('../services/contactGraphService');
    const designCategoriesRepo = require('../repositories/designCategoriesRepository');
    const contactLinksRepository = require('../repositories/contactLinksRepository');
    const graph = await contactGraph.loadGraph();
    const nodes = [];
    for (const node of graph.nodes.values()) {
      nodes.push({
        id: node.contact_id, name: node.name, type: node.type,
        phone: await contactGraph.livePhoneOf(node),
        whatsapp: node.whatsapp || '', notes: node.notes || '',
        customer_id: node.customer_id || '',
      });
    }
    const edges = (await contactLinksRepository.getActive())
      .map((l) => ({ from: l.from_contact_id, to: l.to_contact_id, relation: l.relation }));
    const categories = {};
    for (const cat of await designCategoriesRepo.listCategories()) {
      const buyers = await contactGraph.buyersOfCategory(cat);
      if (buyers.length) categories[cat] = buyers;
    }
    res.json({ ok: true, generatedAt: new Date().toISOString(), nodes, edges, categories });
  } catch (e) {
    logApiError('GET /api/contacts/graph', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/* ── WEB-2 — Ops Dashboard endpoints (read-only, key-gated) ──────────────
 * Serve the atfactoryprice.live admin dashboard: live operational state
 * from the bot's world (Sheets). Every section is best-effort — one broken
 * sheet must not blank the whole dashboard, so sections carry their own
 * error strings instead of failing the request. */

/**
 * ANA-1a: humans authenticate with a magic-link SESSION (cookie, minted by
 * the bot — Telegram is the identity provider); servers keep using the
 * X-API-Key. Returns the acting identity: a session identity for humans,
 * or {role:'admin', via:'api_key'} for the key. False (response already
 * sent) when neither is valid.
 */
async function gate(req, res) {
  const webSessionService = require('../services/webSessionService');
  const identity = await webSessionService.identityFromRequest(req);
  if (identity) return identity;
  if (!config.botApiKey) {
    res.status(503).json({ ok: false, error: 'Ops API disabled: server has no BOT_API_KEY configured.' });
    return false;
  }
  if (!hasValidApiKey(req)) {
    res.status(403).json({ ok: false, error: 'Sign in via the bot (📊 Dashboard) or provide X-API-Key.' });
    return false;
  }
  return { role: 'admin', via: 'api_key', departments: [], warehouses: [] };
}

/**
 * ANA-1 owner decision (20-Jul): managers see THEIR departments' numbers
 * only; region scoping via their warehouses list. Admins see everything.
 */
function scopeUsers(identity, users) {
  if (!identity || identity.role === 'admin') return users;
  const depts = new Set((identity.departments || []).map((d) => d.toLowerCase()));
  return users.filter((u) => (u.departments || [u.department]).filter(Boolean)
    .some((d) => depts.has(String(d).toLowerCase())));
}

/**
 * Run one dashboard section, degrading to `{ error }` so a single failing
 * section can't take down the whole overview payload. The soft-fail is
 * deliberate; the log line is not optional — without it a permanently
 * broken section shows an error in the UI and nothing on the server.
 */
async function section(fn) {
  try {
    return await fn();
  } catch (e) {
    logApiError('GET /api/ops/overview (section)', e);
    return { error: e.message };
  }
}

async function getOpsOverview(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  const todayIso = todayInLagos();  // TIME-1
  const [approvals, attendance, notes, samples, orders, audits] = await Promise.all([
    section(async () => {
      const pending = await require('../repositories/approvalQueueRepository').getAllPending();
      return { pending: pending.length };
    }),
    section(async () => {
      const attendanceService = require('../services/attendanceService');
      let audience = await attendanceService.getAudience();
      if (identity.role !== 'admin') {
        const users = await require('../repositories/usersRepository').getAll();
        const inScope = new Set(scopeUsers(identity, users).map((u) => String(u.user_id)));
        audience = audience.filter((a) => inScope.has(a.user_id));
      }
      const { rows } = await attendanceService.getTodayAll();
      const marked = new Set(rows.map((r) => String(r.telegram_id)));
      return { required: audience.length, marked: audience.filter((a) => marked.has(a.user_id)).length };
    }),
    section(async () => {
      const all = await require('../repositories/customerNotesRepository').getAll();
      const cutoff = lagosDayPlus(-7);  // TIME-1
      return { total: all.length, last7: all.filter((n) => String(n.created_at) >= cutoff).length };
    }),
    section(async () => {
      const out = (await require('../repositories/samplesRepository').getAll())
        .filter((s) => (s.status || '') === 'with_customer');
      return { out: out.length };
    }),
    section(async () => {
      const all = await require('../repositories/ordersRepository').getAll();
      return { pending: all.filter((o) => (o.status || '') === 'pending').length };
    }),
    section(async () => {
      const takes = require('../repositories/stockTakesRepository');
      const rows = (await takes.getAll())
        .filter((r) => normDay(r.audited_at) === todayIso  // TIME-1 — Lagos day both sides
          && !takes.isPdfRow(r));                            // AUD-P1 — a store's PDF row is not an audit
      const flagged = rows.filter((r) => r.result === 'flagged').length;
      const cleared = rows.filter((r) => r.result === 'flag_cleared').length;
      return { today: rows.length, openFlags: Math.max(flagged - cleared, 0) };
    }),
  ]);
  // SNAP-3 spend visibility: today's metered OCR reads (since restart).
  let ocr = { error: 'unavailable' };
  try { ocr = require('../services/vision').getOcrUsage(); } catch (_) { /* section-isolated */ }
  res.json({ ok: true, generatedAt: new Date().toISOString(), approvals, attendance, notes, samples, orders, audits, ocr });
}

async function getOpsApprovals(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  if (identity.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Approvals oversight is admin-only.' });
  }
  try {
    const pending = await require('../repositories/approvalQueueRepository').getAllPending();
    const { formatAction } = require('../risk/evaluate');
    const approvalCards = require('../services/approvalCards');
    const rows = [];
    for (const p of [...pending].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 100)) {
      const aj = p.actionJSON || {};
      rows.push({
        requestId: p.requestId,
        action: formatAction ? formatAction(aj) : (aj.action || 'action'),
        requester: await approvalCards.resolveUserLabel(p.user),
        createdAt: p.createdAt || '',
        ageDays: p.createdAt ? Math.floor((Date.now() - Date.parse(p.createdAt)) / 86400000) : null,
      });
    }
    res.json({ ok: true, total: pending.length, rows });
  } catch (e) {
    logApiError('GET /api/ops/approvals', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/**
 * WEB-1 — one pending request in full, rendered as the SAME card an admin
 * sees in Telegram.
 *
 * The audit's D-4 is why this exists: five of eight rows on the biggest
 * approval page rendered as identical strings, and the screen they open
 * commits an irreversible approve/reject. A list you cannot tell apart is
 * a blind choice. On the web the row can carry its id and open the full
 * card, which is the cheapest way to make the choice sighted.
 *
 * READ-ONLY, deliberately and permanently. There is no approve or reject
 * endpoint anywhere in this API and there must not be: approvals ride the
 * two-admin pipeline in Telegram, with its self-approval and dual-signature
 * guards. The web shows; Telegram decides.
 */
async function getOpsApprovalDetail(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  if (identity.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Approvals oversight is admin-only.' });
  }
  try {
    const requestId = String(req.params.requestId || '').trim();
    if (!requestId) return res.status(400).json({ ok: false, error: 'requestId required.' });

    const pending = await require('../repositories/approvalQueueRepository').getAllPending();
    const item = pending.find((p) => String(p.requestId) === requestId);
    if (!item) {
      // Already approved or rejected — not an error, just no longer pending.
      return res.status(404).json({ ok: false, error: 'Not pending (already resolved, or unknown).' });
    }
    const approvalCards = require('../services/approvalCards');
    const riskEvaluate = require('../risk/evaluate');
    const aj = item.actionJSON || {};

    let card = '';
    try { card = await approvalCards.buildCardFromActionJSON(aj); } catch (_) { /* card is best-effort */ }

    res.json({
      ok: true,
      requestId: item.requestId,
      action: aj.action || '',
      actionLabel: riskEvaluate.formatAction ? riskEvaluate.formatAction(aj) : (aj.action || 'action'),
      requester: await approvalCards.resolveUserLabel(item.user),
      requesterId: String(item.user || ''),
      createdAt: item.createdAt || '',
      ageDays: item.createdAt ? Math.floor((Date.now() - Date.parse(item.createdAt)) / 86400000) : null,
      riskReason: item.riskReason || '',
      // How many distinct admin taps this needs — the thing an admin most
      // wants to know before opening Telegram to act on it.
      approvalsRequired: riskEvaluate.requiredAdminApprovals
        ? riskEvaluate.requiredAdminApprovals({
          action: aj.action, requesterIsAdmin: false, adminCount: undefined })
        : 1,
      approvalsSoFar: Array.isArray(aj.approvals) ? aj.approvals.length : 0,
      card,
    });
  } catch (e) {
    logApiError('GET /api/ops/approvals/:requestId', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

async function getOpsAttendance(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  try {
    const attendanceService = require('../services/attendanceService');
    const cfg = await attendanceService.getConfig();
    let audience = await attendanceService.getAudience();
    if (identity.role !== 'admin') {
      const users = await require('../repositories/usersRepository').getAll();
      const inScope = new Set(scopeUsers(identity, users).map((u) => String(u.user_id)));
      audience = audience.filter((a) => inScope.has(a.user_id));
    }
    const { date, rows } = await attendanceService.getTodayAll();
    const byId = new Map(rows.map((r) => [String(r.telegram_id), r]));
    res.json({
      ok: true, date, deadline: cfg.deadlineTime,
      marked: audience.filter((a) => byId.has(a.user_id)).map((a) => {
        const r = byId.get(a.user_id);
        // TIME-1 — the row's `date` is already Lagos while this clock was
        // sliced from the UTC ISO, so the panel showed a Lagos day beside a
        // UTC hour (08:45 check-in rendered 07:45). One timezone now.
        const at = r.logged_at ? (fmtDate.withTime(r.logged_at).split(', ')[1] || '') : '';
        return { name: a.name, location: r.location, at, viaAdmin: r.logged_via === 'admin' };
      }),
      missing: audience.filter((a) => !byId.has(a.user_id)).map((a) => ({ name: a.name })),
    });
  } catch (e) {
    logApiError('GET /api/ops/attendance', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

async function getOpsStockTakes(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  try {
    const takes = require('../repositories/stockTakesRepository');
    // AUD-P1 — the feed lists counts of designs; a store's PDF rows are left out.
    let all = (await takes.getAll()).filter((r) => !takes.isPdfRow(r));
    if (identity.role !== 'admin') {
      // Region scoping (owner 20-Jul): a manager attached to e.g. the Kano
      // region sees their own warehouses' audits only.
      const mine = new Set((identity.warehouses || []).map((w) => String(w).toLowerCase()));
      all = all.filter((r) => mine.has(String(r.warehouse).toLowerCase()));
    }
    const recent = [...all].sort((a, b) => String(b.audited_at).localeCompare(String(a.audited_at))).slice(0, 80)
      .map((r) => ({
        id: r.stocktake_id, warehouse: r.warehouse, design: r.design, result: r.result,
        book: `${r.sheet_bales}+${r.sheet_bundles}`,
        counted: r.counted_bales === null ? '' : `${r.counted_bales}+${r.counted_bundles ?? 0}`,
        auditor: r.auditor, at: r.audited_at,
      }));
    res.json({ ok: true, rows: recent });
  } catch (e) {
    logApiError('GET /api/ops/stock-takes', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/**
 * DML-1 — GET /api/ops/design-movement?design=&warehouse=&range=
 *
 * The per-design stock statement that explains a physical-count mismatch.
 * Read-only and money-free: goods, packaging and yards, nothing else.
 *
 * Access mirrors the stock-takes feed rather than the admin-only allocation
 * and Gantt pages: this ledger is built from the very StockTakes and
 * Inventory rows a warehouse manager is already trusted to see, and it is
 * the screen that makes their own recount actionable. A manager is held to
 * their own warehouses; asking for another one is refused, not silently
 * re-scoped, so a deep link can never mislead about whose shelf it shows.
 */
async function getOpsDesignMovement(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  try {
    const design = String((req.query && req.query.design) || '').trim();
    const warehouse = String((req.query && req.query.warehouse) || '').trim();
    if (identity.role !== 'admin' && warehouse) {
      const mine = new Set((identity.warehouses || []).map((w) => String(w).toLowerCase()));
      if (!mine.has(warehouse.toLowerCase())) {
        return res.status(403).json({ ok: false, error: `${warehouse} is not one of your warehouses.` });
      }
    }
    const service = require('../services/designMovementService');
    // No design yet (the page opened without a deep link): answer with the
    // tappable lists alone, so the scope bar can be built without a second
    // endpoint and without ever offering a free-text box.
    if (!design || !warehouse) {
      const lists = await service.pickers({ warehouse });
      const warehouses = identity.role === 'admin'
        ? lists.warehouses
        : lists.warehouses.filter((w) => (identity.warehouses || [])
          .some((mine) => String(mine).toLowerCase() === String(w).toLowerCase()));
      return res.json({ ok: true, needs_design: true, warehouse, pickers: { ...lists, warehouses } });
    }
    const payload = await service.build({
      design, warehouse, range: (req.query && req.query.range) || '',
    });
    if (identity.role !== 'admin') {
      payload.pickers.warehouses = payload.pickers.warehouses.filter((w) => (identity.warehouses || [])
        .some((mine) => String(mine).toLowerCase() === String(w).toLowerCase()));
    }
    res.json({ ok: true, ...payload });
  } catch (e) {
    if (e && e.code === 'BAD_REQUEST') return res.status(400).json({ ok: false, error: e.message });
    logApiError('GET /api/ops/design-movement', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

// ---------------------------------------------------------------------------
// EXT-1 — customer-facing ledger API (owner 22-Jul): OTP over WhatsApp/SMS →
// customer-scoped bearer token → the customer's OWN ledger. Public-facing,
// so it carries its own per-IP throttle on top of extLedgerService's
// per-phone limits and daily caps ("no money leakages").
// ---------------------------------------------------------------------------

const _ipHits = new Map(); // ip → [timestamps]
const _IP_CAP = 20000;
function clientIp(req) {
  // Behind Railway's proxy the RIGHTMOST X-Forwarded-For entry is the one
  // the trusted edge appended; the leftmost is client-controlled and
  // trivially spoofable. Prefer the rightmost, fall back to the socket.
  const xff = String(req.headers['x-forwarded-for'] || '');
  if (xff) { const parts = xff.split(',').map((s) => s.trim()).filter(Boolean); if (parts.length) return parts[parts.length - 1]; }
  return String((req.socket && req.socket.remoteAddress) || 'unknown');
}
function ipThrottle(req, res, max = 30) {
  const ip = clientIp(req);
  const now = Date.now();
  const hits = (_ipHits.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  hits.push(now);
  _ipHits.delete(ip); _ipHits.set(ip, hits); // re-insert = mark most-recent (LRU order)
  // Memory guard: evict the OLDEST entries only — never clear all (a full
  // clear would let an attacker flush every real client's counters).
  while (_ipHits.size > _IP_CAP) { const oldest = _ipHits.keys().next().value; _ipHits.delete(oldest); }
  if (hits.length > max) {
    res.status(429).json({ ok: false, error: 'Too many requests — slow down.' });
    return false;
  }
  return true;
}

/** POST /api/ext/otp/request {phone, channel} */
async function postExtOtpRequest(req, res) {
  if (!ipThrottle(req, res, 30)) return;
  try {
    const { phone, channel } = req.body || {};
    const out = await require('../services/extLedgerService')
      .requestOtp(String(phone || ''), ['whatsapp', 'sms'].includes(channel) ? channel : 'whatsapp');
    res.status(out.ok ? 200 : 400).json(out);
  } catch (e) { logApiError('POST /api/ext/otp/request', e); res.status(500).json({ ok: false, error: 'Something went wrong.' }); }
}

/** POST /api/ext/otp/verify {phone, code} → {token, customer} */
async function postExtOtpVerify(req, res) {
  if (!ipThrottle(req, res, 60)) return;
  try {
    const { phone, code } = req.body || {};
    const out = await require('../services/extLedgerService').verifyOtp(String(phone || ''), String(code || ''));
    res.status(out.ok ? 200 : 401).json(out);
  } catch (e) { logApiError('POST /api/ext/otp/verify', e); res.status(500).json({ ok: false, error: 'Something went wrong.' }); }
}

/** GET /api/ext/ledger — Authorization: Bearer <token>. */
async function getExtLedger(req, res) {
  if (!ipThrottle(req, res, 120)) return;
  try {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const out = await require('../services/extLedgerService').getLedger(token);
    res.status(out.ok ? 200 : (out.status || 401)).json(out);
  } catch (e) { logApiError('GET /api/ext/ledger', e); res.status(500).json({ ok: false, error: 'Something went wrong.' }); }
}

/* ── SUP-1 — the customer's SUPPLY RECORD (atfactoryprice.live/ledger.html)
 *
 * Four read-only endpoints behind the EXT-1 bearer session. They are the
 * goods-only face of exactly what /sl/:token already renders — every figure
 * comes from supplyLedgerService and every document from the /sl/ proxy's
 * own lookup — so the two surfaces cannot drift apart.
 *
 * OWNER LOCK: not one naira crosses this boundary. No rate, no amount, no
 * payment, and never a landed cost. Each body below is a WHITELIST built
 * field by field from the service's output — never a spread of an internal
 * row — so a money column added upstream tomorrow cannot leak through here
 * by accident. The same rule kills internal ids, created_by and sheet row
 * indexes: the customer sees goods, dates and their own documents.
 */

/** Days are the ledger's own `YYYY-MM-DD` keys; anything else is not a day. */
const SUPPLY_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Printed design codes: "8802-A", "9031-C", "9037". No path tricks. */
const DESIGN_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

/**
 * The customer behind `Authorization: Bearer <token>`, or null once a 401
 * has been sent. Sessions are minted ONLY by the OTP flow, so this is the
 * single gate for every supply endpoint.
 *
 * @returns {Promise<string|null>} canonical customer name
 */
async function supplySession(req, res) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const extLedgerService = require('../services/extLedgerService');
  const customer = await extLedgerService.sessionCustomer(token);
  if (!customer) {
    res.status(401).json({ ok: false, error: 'Session expired — please sign in again.' });
    return null;
  }
  // SUP-2 — the supply record is name-keyed just like the money one, so it
  // inherits the same refusal: two live customers sharing a display name
  // would see one merged record. Every /api/ext/supply* endpoint routes
  // through here; the admin-minted /sl/<token> page is the OTHER door onto
  // the same data and carries the identical guard in
  // supplyLedgerWebController.
  const refusal = await extLedgerService.accessRefusalFor(customer);
  if (refusal) {
    res.status(refusal.status).json({ ok: false, error: refusal.error });
    return null;
  }
  return customer;
}

/**
 * GET /api/ext/supply — the whole record: one row per day + the hero totals.
 *
 * Rows carry `kind`. buildLedger returns approved RETURNS alongside
 * supplies, and a page that rendered a return as a supply would both
 * disagree with /sl/ and overstate what the customer holds — so the kind
 * travels with the row instead of being flattened away.
 */
async function getExtSupply(req, res) {
  if (!ipThrottle(req, res, 120)) return;
  try {
    const customer = await supplySession(req, res);
    if (!customer) return;
    const supplyLedger = require('../services/supplyLedgerService');
    const { entries, net } = await supplyLedger.buildLedger(customer);

    // The ledger groups by DAY and so carries no design codes; they come
    // from the same dayDetail the /sl/ page calls per day. Both reads ride
    // inventoryRepository's short-lived cache, so a long record still costs
    // ONE sheet read, not one per day (the quota lesson from /sl/, 07-Aug).
    const days = [];
    for (const e of entries) {
      let designs = [];
      if (e.kind === 'supply') {
        try {
          designs = (await supplyLedger.dayDetail(customer, e.day))
            .map((d) => String(d.design || '')).filter(Boolean);
        } catch (err) { logApiError(`GET /api/ext/supply designs ${e.day}`, err); }
      }
      days.push({
        date: String(e.day),
        kind: e.kind === 'return' ? 'return' : 'supply',
        designs,
        bales: Number(e.bales) || 0,
        yards: Math.round(Number(e.yards) || 0),
      });
    }

    res.json({
      ok: true,
      customer: String(customer),
      days,
      // Always from the service's own net — a page that summed the visible
      // rows would count a bale supplied in two parts twice and would drop
      // returns entirely once paging hid them.
      totals: {
        bales: Number(net.bales) || 0,
        yards: Math.round(Number(net.yards) || 0),
        thans: Number(net.thans) || 0,
      },
    });
  } catch (e) { logApiError('GET /api/ext/supply', e); res.status(500).json({ ok: false, error: 'Something went wrong.' }); }
}

/**
 * GET /api/ext/supply/day/:day — one day opened up: design → shade →
 * printed bale numbers → yards, plus the day's sale documents by position.
 *
 * Documents are listed as `{i, label}` only. The Telegram file_id stays
 * server-side: handing it out would let anyone with the bot token fetch the
 * file directly, outside this session.
 */
async function getExtSupplyDay(req, res) {
  if (!ipThrottle(req, res, 120)) return;
  try {
    const customer = await supplySession(req, res);
    if (!customer) return;
    const day = String(req.params.day || '');
    if (!SUPPLY_DAY_RE.test(day)) return res.status(400).json({ ok: false, error: 'Bad day.' });

    const detail = await require('../services/supplyLedgerService').dayDetail(customer, day);
    const designs = detail.map((d) => ({
      design: String(d.design || ''),
      category: String(d.category || ''),
      shades: (d.shades || []).map((s) => ({
        shade: String(s.shade || ''),
        bales: (s.bales || []).map((b) => String(b)),
        yards: Math.round(Number(s.yards) || 0),
      })),
    }));

    let docs = [];
    try {
      const found = await require('./supplyLedgerWebController')._internals.docsForDay(customer, day);
      docs = found.map((d, i) => ({
        i,
        label: d.kind === 'document' ? `Sale document ${i + 1}` : `Sale photo ${i + 1}`,
      }));
    } catch (err) { logApiError(`GET /api/ext/supply/day/${day} docs`, err); }

    res.json({ ok: true, day, designs, docs });
  } catch (e) { logApiError('GET /api/ext/supply/day', e); res.status(500).json({ ok: false, error: 'Something went wrong.' }); }
}

/**
 * GET /api/ext/supply/doc/:day/:i — stream one sale document.
 *
 * Same file resolution as the /sl/ proxy, authenticated by the bearer
 * session instead of a token in the URL. CROSS-CUSTOMER SAFETY: the docs
 * are resolved FOR THE SESSION'S CUSTOMER first and :i only indexes into
 * that list, so walking :day and :i can reach nothing but this customer's
 * own documents — there is no global id to guess.
 */
async function getExtSupplyDoc(req, res, bot) {
  if (!ipThrottle(req, res, 120)) return;
  try {
    const customer = await supplySession(req, res);
    if (!customer) return;
    const day = String(req.params.day || '');
    if (!SUPPLY_DAY_RE.test(day)) return res.status(404).send('Not found');
    // Strict digits, not parseInt: "1e0" and "0.5" both parse to a number
    // and would quietly serve a DIFFERENT document than the one addressed.
    if (!/^\d{1,3}$/.test(String(req.params.i || ''))) return res.status(404).send('Not found');
    const idx = parseInt(req.params.i, 10);
    const docs = await require('./supplyLedgerWebController')._internals.docsForDay(customer, day);
    const d = Number.isInteger(idx) && idx >= 0 ? docs[idx] : null;
    if (!d || !d.fileId || !bot) return res.status(404).send('Not found');
    const dl = await require('../utils/telegramFiles').downloadTelegramFile(bot, d.fileId);
    res.set('Content-Type', dl.mimeType || (d.kind === 'document' ? 'application/pdf' : 'image/jpeg'));
    res.set('Cache-Control', 'private, max-age=3600');
    res.send(dl.buffer);
  } catch (e) { logApiError('GET /api/ext/supply/doc', e); res.status(404).send('Not found'); }
}

/**
 * Was this design ever supplied to this customer? Alias-aware, via the same
 * namesFor() the ledger uses.
 *
 * Without this check the catalogue endpoint would be a logged-in
 * enumeration of the entire design book: one guessed code at a time, any
 * customer could pull every picture the office has ever published.
 */
async function supplyHasDesign(customer, design) {
  const supplyLedger = require('../services/supplyLedgerService');
  const wants = new Set(await supplyLedger.namesFor(customer));
  const want = String(design || '').trim().toLowerCase();
  if (!want) return false;
  const rows = await require('../repositories/inventoryRepository').getSoldRows();
  return rows.some((r) => wants.has(String(r.soldTo || '').trim().toLowerCase())
    && String(r.design || '').trim().toLowerCase() === want);
}

/**
 * GET /api/ext/design/:code/photo — the catalogue picture for one design,
 * streamed through the bot exactly as the sale documents are.
 *
 * Same lookup the bot uses when it sends a catalogue picture
 * (designAssetsService.getPhotoForSend), so the customer sees the very
 * image the office sends on Telegram. 404 when the design has no active
 * asset — the page just hides the button's content.
 */
async function getExtDesignPhoto(req, res, bot) {
  if (!ipThrottle(req, res, 120)) return;
  try {
    const customer = await supplySession(req, res);
    if (!customer) return;
    const code = String(req.params.code || '').trim();
    if (!DESIGN_CODE_RE.test(code)) return res.status(404).send('Not found');
    if (!await supplyHasDesign(customer, code)) return res.status(404).send('Not found');

    const photo = await require('../services/designAssetsService').getPhotoForSend(code);
    if (!photo || !photo.photo) return res.status(404).send('Not found');
    res.set('Cache-Control', 'private, max-age=86400');
    if (photo.photoSource === 'telegram_file_id') {
      if (!bot) return res.status(404).send('Not found');
      const dl = await require('../utils/telegramFiles').downloadTelegramFile(bot, photo.photo);
      res.set('Content-Type', dl.mimeType || 'image/jpeg');
      return res.send(dl.buffer);
    }
    if (Buffer.isBuffer(photo.photo)) {
      res.set('Content-Type', 'image/jpeg');
      return res.send(photo.photo);
    }
    // photoSource 'drive_url' — the bytes were unreachable (Drive download
    // already failed upstream). Redirecting the customer to a Google URL
    // would leak the asset outside the session, so this is a 404.
    return res.status(404).send('Not found');
  } catch (e) { logApiError('GET /api/ext/design/:code/photo', e); res.status(404).send('Not found'); }
}

/**
 * GET /api/ops/usage — the owner's cumulative channel-usage metric for the
 * WEBSITE (admin/session gated like every ops endpoint).
 */
async function getOpsUsage(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  if (identity.role !== 'admin') return res.status(403).json({ ok: false, error: 'Admins only.' });
  try {
    const usage = await require('../services/usageMeterService').totals();
    res.json({ ok: true, ...usage });
  } catch (e) { logApiError('GET /api/ops/usage', e); res.status(500).json({ ok: false, error: e.message }); }
}

/**
 * MYP-1 §15c/§16 — the allocation matrix.
 * GET: rows = linked people + role marketers; columns = designs with
 *      categories; cells = allocations; availability per (warehouse,design)
 *      so the page can show the cap context. Admin-only.
 * POST: one cell or a mode flip — SESSION-ONLY (the magic link is the §15c
 *       grant; the shared API key never writes allocations) and always
 *       through allocationService, so the never-more-than-the-warehouse-
 *       holds cap cannot be bypassed by choosing the web door.
 */
async function getOpsAllocations(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  if (identity.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Allocations are admin-only.' });
  }
  try {
    const linkedAccessService = require('../services/linkedAccessService');
    const usersRepository = require('../repositories/usersRepository');
    const allocRepo = require('../repositories/marketerAllocationsRepository');
    const inventoryRepository = require('../repositories/inventoryRepository');
    const designCategoriesRepository = require('../repositories/designCategoriesRepository');
    const myProductsService = require('../services/myProductsService');

    const [linked, users, allocRows, invAll] = await Promise.all([
      linkedAccessService.list(),
      usersRepository.getAll().catch(() => []),
      allocRepo.getAll().catch(() => []),
      inventoryRepository.getAll(),
    ]);

    const people = [
      ...linked.map((l) => ({
        id: l.telegramId, name: l.linkName || l.telegramId, kind: `linked-${l.type}`,
        // PIN-1 — the admin override, so the page can show 📍 vs auto.
        pinnedWarehouse: l.pinnedWarehouse || '',
      })),
      ...users.filter((u) => String(u.role || '').toLowerCase() === 'marketer'
          && String(u.status || 'active').trim().toLowerCase() === 'active')
        .map((u) => ({ id: String(u.user_id), name: u.name || String(u.user_id), kind: 'role-marketer' })),
    ];

    for (const p of people) {
      const mine = (allocRows || []).filter((a) => String(a.marketer_id) === p.id);
      // MYP-2: allocation-driven only — legacy '*' mode rows are ignored.
      p.allocations = mine.filter((a) => String(a.design).trim() !== '*' && Number(a.allocated_qty) > 0)
        .map((a) => ({ design: a.design, shade: String(a.shade || ''), qty: Number(a.allocated_qty) }));
      if (p.kind.startsWith('linked-')) {
        p.warehouse = await myProductsService.sourceWarehouseFor({
          telegramId: p.id, type: p.kind.slice(7), linkName: p.name,
          pinnedWarehouse: p.pinnedWarehouse, // PIN-1 — no extra register read
        }).catch(() => null);
      } else {
        p.warehouse = null; // role marketers: Users.warehouses scope, cap global
      }
    }

    // Availability: distinct available bales per (warehouse, design), and
    // — ALC-1 — the same count at SHADE grain, so the matrix's shade sheet
    // can show the cap the server will actually apply. Both are built in
    // this one pass over the rows already read; counting distinct packageNo
    // per (warehouse, design, shade) mirrors myProductsService
    // .availableForDesign exactly, so the page never contradicts the cap.
    const availability = {};
    const availabilityByShade = {};
    for (const r of invAll) {
      if (r.status !== 'available' || !r.design) continue;
      const w = r.warehouse || '';
      const d = String(r.design).trim();
      availability[w] = availability[w] || {};
      availability[w][d] = availability[w][d] || new Set();
      availability[w][d].add(r.packageNo);
      const sh = String(r.shade == null ? '' : r.shade).trim();
      if (!sh) continue; // a blank shade is the design-level stock, already counted above
      availabilityByShade[w] = availabilityByShade[w] || {};
      availabilityByShade[w][d] = availabilityByShade[w][d] || {};
      availabilityByShade[w][d][sh] = availabilityByShade[w][d][sh] || new Set();
      availabilityByShade[w][d][sh].add(r.packageNo);
    }
    for (const w of Object.keys(availability)) {
      for (const d of Object.keys(availability[w])) availability[w][d] = availability[w][d].size;
    }
    for (const w of Object.keys(availabilityByShade)) {
      for (const d of Object.keys(availabilityByShade[w])) {
        for (const sh of Object.keys(availabilityByShade[w][d])) {
          availabilityByShade[w][d][sh] = availabilityByShade[w][d][sh].size;
        }
      }
    }

    const designs = [...new Set(invAll.filter((r) => r.design).map((r) => String(r.design).trim()))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((d) => ({ design: d, category: designCategoriesRepository.categoryOfSync(d) || '' }));

    res.json({ ok: true, people, designs, availability, availabilityByShade });
  } catch (e) {
    logApiError('GET /api/ops/allocations', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/**
 * GNT-1 — the employee Gantt feed (admin-only, read-only).
 *
 * One bar per live task. The geometry is DERIVED here, never stored (§10):
 *   salaried     started_at → started_at + proposed_hours   (the committed time)
 *   incentivized started_at → proposed_deadline             (the agreed date)
 *   waiting      no start yet — the silent stalls the chart exists to show
 *
 * Money never crosses this line. `hasIncentive` says a bonus EXISTS so the
 * bar can carry a ₦ marker; the amount stays in the Incentives sheet where
 * only finance reads it (the scrum-master rule the Tasks views already keep).
 */
async function getOpsTasks(req, res) {
  const identity = await gate(req, res);
  if (!identity) return;
  if (identity.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'The work plan is admin-only.' });
  }
  try {
    const tasksRepository = require('../repositories/tasksRepository');
    const usersRepository = require('../repositories/usersRepository');
    const incentivesRepository = require('../repositories/incentivesRepository');

    const [all, users, incentives] = await Promise.all([
      tasksRepository.getAll(),
      usersRepository.getAll().catch(() => []),
      incentivesRepository.getAll().catch(() => []),
    ]);

    const nameById = new Map((users || []).map((u) => [String(u.user_id), u.name || String(u.user_id)]));
    const withIncentive = new Set((incentives || []).map((i) => String(i.task_id)));

    // Live work, plus what was signed off today — a chart that dropped
    // finished bars at midnight would erase the day's evidence of delivery.
    const today = todayInLagos();
    const LIVE = new Set(['assigned', 'awaiting_timeline_ack', 'awaiting_incentive',
      'awaiting_final_ack', 'active', 'submitted']);
    const shown = (all || []).filter((t) => {
      if (LIVE.has(t.status)) return true;
      const done = t.approved_at || t.completed_at;
      return t.status === 'completed' && done && normDay(done) === today;
    });

    const tasks = shown.map((t) => ({
      task_id: t.task_id,
      title: t.title,
      person_id: String(t.assigned_to),
      person_name: nameById.get(String(t.assigned_to)) || String(t.assigned_to),
      assigned_by_name: nameById.get(String(t.assigned_by)) || String(t.assigned_by),
      track: t.track === 'incentivized' ? 'incentivized' : 'salaried',
      status: t.status,
      priority: t.priority || 'normal',
      assigned_at: t.assigned_at || t.created_at || '',
      started_at: t.started_at || '',
      // null (not 0) when no time has been committed: Number(null) is 0, and
      // a zero would draw as "ETA 0h" instead of reading as "still waiting".
      eta_hours: (t.proposed_hours === null || t.proposed_hours === undefined || t.proposed_hours === ''
        || !Number.isFinite(Number(t.proposed_hours))) ? null : Number(t.proposed_hours),
      agreed_deadline: t.proposed_deadline || '',
      submitted_at: t.submitted_at || '',
      approved_at: t.approved_at || '',
      hasIncentive: withIncentive.has(String(t.task_id)),
    }));

    // Everyone who could hold work, so an idle person still gets a row —
    // "nothing assigned" is a fact a work plan should show, not hide.
    const holdsWork = new Set(tasks.map((t) => t.person_id));
    const people = (users || [])
      // Active staff, PLUS anyone still holding live work. Filtering on
      // status alone orphaned a deactivated person's unfinished tasks: they
      // stayed in the payload with no row to draw them on, so the work
      // silently left the plan at the moment someone most needs to see it.
      .filter((u) => String(u.status || 'active').trim().toLowerCase() === 'active'
        || holdsWork.has(String(u.user_id)))
      .map((u) => ({ id: String(u.user_id), name: u.name || String(u.user_id) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // A task whose assignee is not on the Users sheet at all still needs a row.
    for (const id of holdsWork) {
      if (!people.some((p) => p.id === id)) {
        const t = tasks.find((x) => x.person_id === id);
        people.push({ id, name: (t && t.person_name) || id });
      }
    }

    res.json({ ok: true, people, tasks, now: new Date().toISOString() });
  } catch (e) {
    logApiError('GET /api/ops/tasks', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

/**
 * PIN-1 — set/clear a linked person's warehouse pin (§15c: a non-approval
 * admin toggle may be operated behind the magic-link session). The pin is
 * one register cell; everything that reads a warehouse (the §16 cap,
 * supply routing, the matrix payload) resolves it on its next read.
 */
async function postOpsPin(req, res) {
  const webSessionService = require('../services/webSessionService');
  const identity = await webSessionService.identityFromRequest(req);
  if (!identity || identity.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Sign in via the bot (📊 Dashboard) — admin only (§15c).' });
  }
  try {
    const b = req.body || {};
    const personId = String(b.personId || '').trim();
    const warehouse = String(b.warehouse || '').trim();
    if (!personId) return res.status(422).json({ ok: false, error: 'personId is required.' });
    const linkedAccessService = require('../services/linkedAccessService');
    const info = await linkedAccessService.infoFor(personId);
    if (!info) return res.status(422).json({ ok: false, error: 'Only linked customers/marketers can be pinned.' });
    if (warehouse) {
      // WH-R1 — a removed warehouse is never pinned (strict); an unpin (blank) is never refused.
      const whReg = require('../services/warehouseRegistry');
      let removedWh;
      try { removedWh = await whReg.removedSet('strict'); } catch (_) {
        return res.status(503).json({ ok: false, error: 'The warehouse list could not be checked just now. Nothing was changed. Try again.' });
      }
      if (whReg.isIn(removedWh, warehouse)) {
        return res.status(422).json({ ok: false, error: `"${warehouse}" was removed as a warehouse. Pick another one, or Auto.` });
      }
      // A pin must name a warehouse that actually exists in live inventory —
      // a typo here would silently zero the person's §16 cap.
      const inventoryRepository = require('../repositories/inventoryRepository');
      const rows = await inventoryRepository.getAll();
      const known = new Set(rows.map((r) => String(r.warehouse || '').trim()).filter(Boolean));
      if (!known.has(warehouse)) {
        return res.status(422).json({ ok: false, error: `Unknown warehouse "${warehouse}" — pick one that holds stock.` });
      }
    }
    const pendingUsersRepo = require('../repositories/pendingUsersRepository');
    const done = await pendingUsersRepo.setPinnedWarehouse(personId, warehouse);
    if (!done) return res.status(422).json({ ok: false, error: 'No identity-register row for that person.' });
    linkedAccessService.invalidate();
    try {
      await require('../repositories/auditLogRepository').append('warehouse_pinned',
        { telegram_id: personId, warehouse: warehouse || '(auto)' }, `web:${identity.userId || 'admin'}`);
    } catch (_) { /* best-effort */ }
    res.json({ ok: true });
  } catch (e) {
    logApiError('POST /api/ops/pin', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

async function postOpsAllocation(req, res) {
  const webSessionService = require('../services/webSessionService');
  const identity = await webSessionService.identityFromRequest(req);
  if (!identity || identity.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Sign in via the bot (📊 Dashboard) — allocation writes are session-only (§15c).' });
  }
  try {
    const allocationService = require('../services/allocationService');
    const b = req.body || {};
    const r = await allocationService.setAllocation({
      personId: b.personId, personName: b.personName || '', design: b.design,
      shade: b.shade || '', qty: b.qty, updatedBy: `web:${identity.userId || 'admin'}`,
    });
    if (!r.ok) return res.status(422).json({ ok: false, error: r.reason, cap: r.cap });
    res.json({ ok: true });
  } catch (e) {
    logApiError('POST /api/ops/allocations', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}

module.exports = {
  getSettings, updateSettings, getAnalyticsSummary, getAnalyticsFeature, getShareAnalytics, getContactsGraph,
  getOpsOverview, getOpsApprovals, getOpsApprovalDetail, getOpsAttendance, getOpsStockTakes,
  postExtOtpRequest, postExtOtpVerify, getExtLedger, getOpsUsage,
  getOpsAllocations, postOpsAllocation, postOpsPin, // PIN-1
  getOpsTasks, // GNT-1 — the employee Gantt feed
  getOpsDesignMovement, // DML-1 — the per-design movement ledger
  // SUP-1 — customer Supply Record (goods only)
  getExtSupply, getExtSupplyDay, getExtSupplyDoc, getExtDesignPhoto,
  _internals: { supplyHasDesign, SUPPLY_DAY_RE, DESIGN_CODE_RE },
};
