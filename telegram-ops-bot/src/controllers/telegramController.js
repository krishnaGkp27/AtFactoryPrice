/**
 * Telegram message and callback handler — Package/Than model.
 */

const intentParser = require('../ai/intentParser');
const inventoryService = require('../services/inventoryService');
const approvalEvents = require('../events/approvalEvents');
const auth = require('../middlewares/auth');
const callbackAck = require('../utils/callbackAck'); // MNU-1 — no silent taps
const menuAnchor = require('../services/menuAnchor'); // MNU-1 — one live menu per chat
const { isNotModified } = require('../utils/telegramUI'); // MNU-1 — identical edit ≠ failure
const riskEvaluate = require('../risk/evaluate');
const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const auditLogRepository = require('../repositories/auditLogRepository');
const analytics = require('../ai/analytics');
const queryEngine = require('../services/queryEngine');
const crmService = require('../services/crmService');
const accountingService = require('../services/accountingService');
const salesFlow = require('../services/salesFlowService');
const sessionStore = require('../utils/sessionStore');
const { trackAux, disposeAux } = require('../utils/flowKit');
const { buildShadeNameMap, buildShadeLabel, layoutShadeRows, buildSelectAllLines, formatShadeRef } = require('../utils/shadeButtons');
const { cmpNumericAware, aggregateStockModel } = require('../utils/inventoryPickers');
const cartFormat = require('../utils/cartFormat');
const shadeWords = require('../utils/shadeWords'); // MIX-1 — `Mixed` for a no-shade stand-in key
const listPager = require('../utils/listPager'); // PGN-1 — ◀ Back / Next ▶ on a long picker
const baleCardPlaces = require('../utils/baleCardPlaces'); // BCD-1 — where each than of a bale is
const settingsRepo = require('../repositories/settingsRepository');
const menuFavourites = require('../services/menuFavourites'); // MNU-2 — the personal row under the fixed grid
const usersRepository = require('../repositories/usersRepository');
const inventoryRepository = require('../repositories/inventoryRepository');
const productTypesRepo = require('../repositories/productTypesRepository');
const designCategoriesRepo = require('../repositories/designCategoriesRepository');
const ordersRepo = require('../repositories/ordersRepository');
const samplesRepo = require('../repositories/samplesRepository');
const customerFollowupsRepo = require('../repositories/customerFollowupsRepository');
const customerNotesRepo = require('../repositories/customerNotesRepository');
const transactionsRepo = require('../repositories/transactionsRepository');
const receiptsRepo = require('../repositories/receiptsRepository');
const driveClient = require('../repositories/driveClient');
const departmentsRepo = require('../repositories/departmentsRepository');
const activityRegistry = require('../services/activityRegistry');
const customersRepo = require('../repositories/customersRepository');
const designAssetsRepo = require('../repositories/designAssetsRepository');
const designAssetsService = require('../services/designAssetsService');
const pricingService = require('../services/pricingService');
const unitDisplayService = require('../services/unitDisplayService');
const stockValueReport = require('../services/stockValueReport');
const goodsReceiptsRepository = require('../repositories/goodsReceiptsRepository');
const colorDetector = require('../ai/colorDetector');
const catalogFlows = require('./catalogFlowController');
const taskFlow = require('../flows/taskFlow');
const notificationsFlow = require('../flows/notificationsFlow');
const salesWorkflowView = require('../flows/salesWorkflowView');
const goodsReceiptFlow = require('../flows/goodsReceiptFlow');
const procurementPlanView = require('../flows/procurementPlanView');
const bulkReceiveFlow = require('../flows/bulkReceiveFlow');
const photoReceiveFlow = require('../flows/photoReceiveFlow');
const warehouseFlow = require('../flows/warehouseFlow');
const salesReportFlow = require('../flows/salesReportFlow');
const adminFeed = require('../services/adminFeed');
const menuNav = require('../utils/menuNav');
const navGuard = require('../utils/navGuard');
const sessionJanitor = require('../services/sessionJanitor');
const { downloadTelegramFile } = require('../utils/telegramFiles');
const idGenerator = require('../utils/idGenerator');
const config = require('../config');
const logger = require('../utils/logger');

/** Resolve userId to display name: Users sheet name, then Telegram first_name/username, then ID. */
async function getRequesterDisplayName(userId, msgOrNull) {
  try {
    const u = await usersRepository.findByUserId(userId);
    if (u && u.name) return u.name;
  } catch (_) {}
  if (msgOrNull && msgOrNull.from) {
    if (msgOrNull.from.first_name) return msgOrNull.from.first_name;
    if (msgOrNull.from.username) return `@${msgOrNull.from.username}`;
  }
  return String(userId);
}

// Approval request IDs flow through idGenerator (single source of truth).
const genId = require('../utils/idGenerator').requestId;
// APX-4 — display-only short refs for those ids (R-XXXX); buttons and
// sheet rows keep the full UUID underneath.
const { shortRequestRef } = require('../services/approvalCards');

/**
 * CUS-2 — shared gate for EVERY new-customer door (CRM tile + the embedded
 * sample/order/receipt doors): honors the Settings freeze and refuses names
 * that collide with an existing customer's name or alias. The embedded
 * doors used to bypass both rules.
 */
async function checkCustomerCreationGate(name) {
  const settings = await settingsRepo.getAll().catch(() => ({}));
  if (Number(settings.CUSTOMER_CREATION_ENABLED ?? 1) !== 1) {
    return { ok: false, message: '🔒 Customer creation is temporarily frozen (list cleanup in progress). Pick an existing customer instead.' };
  }
  try {
    const free = await require('../services/customerEntity').assertNameFree(name);
    if (!free.ok) {
      const ex = free.existing || {};
      const head = `⚠️ *${name}* already exists${ex.name && ex.name !== name ? ` (as *${ex.name}*)` : ''}${ex.customer_id ? ` — ${ex.customer_id}` : ''}.`;
      return { ok: false, exists: true, head, message: `${head} Go back and pick them from the customer list.` };
    }
  } catch (e) {
    logger.warn(`checkCustomerCreationGate: lookup failed (allowing): ${e.message}`);
  }
  return { ok: true };
}

const { editOrSend, editOrSendAnchored, sendLong } = require('../utils/telegramUI');
// ANL-1 — usage analytics capture (fire-and-forget; no-op until enabled).
const usageTracker = require('../services/usageTracker');

/**
 * CUS-1 — the ONLY way a typed string reaches a customer field anywhere:
 * it is a SEARCH over the official list, never a value. Exactly one match
 * (or an exact hit) selects the canonical customer; several matches become
 * tappable chips (cpk:<i>); none refuses with the single-door hint. No path
 * through here can create a customer.
 *
 * Returns {ok:true, customer} when selection completed inline, {ok:false}
 * when chips were offered or the search came up empty (caller just returns —
 * the chip tap resumes the flow via handleCustomerPickCallback).
 */
async function resolveCustomerTyped(bot, chatId, userId, session, typed) {
  const customerEntity = require('../services/customerEntity');
  const q = String(typed || '').trim();
  if (!q) {
    await bot.sendMessage(chatId, 'Type part of the customer name to search.');
    return { ok: false };
  }
  const hits = await customerEntity.search(q);
  const exact = hits.find((c) => c.name.toLowerCase() === q.toLowerCase());
  if (exact) return { ok: true, customer: exact };
  if (hits.length === 1) return { ok: true, customer: hits[0] };
  if (hits.length > 1) {
    const active = hits.slice(0, 8);
    session._custPick = active.map((c) => ({ id: c.customer_id, name: c.name }));
    sessionStore.set(userId, session);
    const rows = active.map((c, i) => ([{ text: `👤 ${customerEntity.labelFor(c, active)}`, callback_data: `cpk:${i}` }]));
    await bot.sendMessage(chatId, `Customers matching “${q}” — tap one:`, { reply_markup: { inline_keyboard: rows } });
    return { ok: false };
  }
  await bot.sendMessage(chatId,
    `No customer matches “${q}”. Type again to search, or ask an admin to add them via 👥 CRM → ➕ Add Contact first.`);
  return { ok: false };
}

/**
 * CUS-1 — what each flow does the moment a customer is picked from cpk:
 * chips. Mirrors the flow's own typed-step continuation exactly.
 */
const CUSTOMER_PICK_CONTINUATIONS = {
  sample_flow: { nextStep: 'quantity', prompt: 'How many sample pieces?' },
  order_flow: { nextStep: 'quantity', prompt: 'Enter quantity:' },
  receipt_flow: { nextStep: 'amount', prompt: 'Enter the payment amount received (NGN):' },
  supply_req_flow: { nextStep: null, prompt: null }, // resumes via its own picker
};

/** CUS-1 — rpk: the record-payment candidate tap. Re-runs the same
 *  approval-queue path the typed command used, with the canonical name. */
async function handleRecordPaymentPickCallback(bot, callbackQuery) {
  const data = callbackQuery.data || '';
  if (!data.startsWith('rpk:')) return false;
  const userId = String(callbackQuery.from.id);
  const chatId = callbackQuery.message.chat.id;
  try { await bot.answerCallbackQuery(callbackQuery.id); } catch (_) { /* stale */ }
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'rp_pick_flow') {
    try { await bot.sendMessage(chatId, 'That list expired — type the payment again.'); } catch (_) {}
    return true;
  }
  const pick = (session._custPick || [])[parseInt(data.slice(4), 10)];
  if (!pick) { try { await bot.sendMessage(chatId, 'Expired — type the payment again.'); } catch (_) {} return true; }
  const { rpAmount, rpMethod } = session;
  sessionStore.clear(userId);
  const queued = await requireApproval(bot, chatId, { from: { id: userId }, chat: { id: chatId } }, userId, 'record_payment',
    { action: 'record_payment', customer: pick.name, customerId: pick.id, amount: rpAmount, method: rpMethod },
    await require('../services/approvalCards').buildPaymentCard({ customer: pick.name, amount: rpAmount, method: rpMethod }));
  if (queued) return true;
  const payRes = await crmService.recordPayment({ customer: pick.name, amount: rpAmount, method: rpMethod, userId });
  if (payRes.status === 'completed') {
    await bot.sendMessage(chatId, `✅ Payment recorded: ${money.sale(payRes.paid)} from ${payRes.customer}.\nBalance: ${money.sale(payRes.previousBalance)} → ${money.sale(payRes.newBalance)}${saleLegendLine()}`);
  } else {
    await bot.sendMessage(chatId, `⚠️ ${payRes.message || 'Payment failed.'}`);
  }
  return true;
}

async function handleCustomerPickCallback(bot, callbackQuery) {
  const data = callbackQuery.data || '';
  if (!data.startsWith('cpk:')) return false;
  const userId = String(callbackQuery.from.id);
  const chatId = callbackQuery.message.chat.id;
  try { await bot.answerCallbackQuery(callbackQuery.id); } catch (_) { /* stale */ }
  const session = sessionStore.get(userId);
  const pick = session && (session._custPick || [])[parseInt(data.slice(4), 10)];
  if (!session || !pick) {
    try { await bot.sendMessage(chatId, 'That list expired — type the customer name again.'); } catch (_) {}
    return true;
  }
  session.customer = pick.name;          // canonical display name
  session.customerId = pick.id;          // CUS-1 — the entity key rides along
  session._custPick = null;
  const cont = CUSTOMER_PICK_CONTINUATIONS[session.type];
  if (cont && cont.nextStep) {
    session.step = cont.nextStep;
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, `Customer: *${pick.name}*\n\n${cont.prompt}`, { parse_mode: 'Markdown' });
  } else if (session.type === 'supply_req_flow') {
    session.step = 'salesperson';
    sessionStore.set(userId, session);
    await showSupplySalespersonPicker(bot, chatId, userId, false);
  } else {
    sessionStore.set(userId, session);
  }
  return true;
}

async function requireApproval(bot, chatId, msg, userId, action, actionJSON, summary) {
  const risk = await riskEvaluate.evaluate({ action, userId });
  if (risk.risk !== 'approval_required') return false;
  const requestId = genId();
  // APG-1 — raised through the gate: a double tap is one request.
  const raised = await require('../services/approvalGate').raise({
    requestId, fresh: true, audit: false, userId: userId, actionJSON, riskReason: risk.reason,
  });
  if (raised.ok === false) {
    // The type's own rule refused it (one revert per sale): say which
    // request is already open rather than answering with nothing.
    await bot.sendMessage(chatId,
      `⏳ The same request is already waiting for approval (${shortRequestRef(raised.twin.requestId)}). Nothing new was raised.`);
    return true;
  }
  if (!raised.created) return true;
  await auditLogRepository.append('approval_queued', { requestId, reason: risk.reason }, userId);
  // ANL-2 — approval_queued is now tracked inside approvalQueueRepository
  // .append (the seam ALL ~25 producers share); a second emit here would
  // double-count this path's completions.
  const isAdm = config.access.adminIds.includes(userId);
  const approverLabel = isAdm ? '2nd admin' : 'admin';
  // APX-4 — human-readable ref; the raw UUID stays internal.
  await bot.sendMessage(chatId, `⏳ Needs ${approverLabel} approval (${risk.reason}). Ref: ${shortRequestRef(requestId)}`);
  const userLabel = await getRequesterDisplayName(userId, msg);
  const excludeId = isAdm ? userId : undefined;
  // CNET-2 — an add_contact card carries the full parsed detail and the
  // destination chips (Customer / Contact / Network) instead of a bare
  // Approve, so the admin routes the person while approving.
  const approvalCardsMod = require('../services/approvalCards');
  const kb = approvalCardsMod.keyboardForRequest(requestId, actionJSON);
  const cardText = kb ? await approvalCardsMod.buildCardFromActionJSON(actionJSON) : summary;
  await approvalEvents.notifyAdminsApprovalRequest(bot, requestId, userLabel, cardText, risk.reason, excludeId,
    kb ? { keyboard: kb } : {});
  return true;
}

// Formatting is centralized in src/utils/format.js; this controller keeps
// `fmtQty` as a thin wrapper because inventory/sales reports here show
// fractional yards (2 decimals) while format.js defaults to integer quantities.
// CUR-1 (BUSINESS_RULES §17): money on this controller's sales / inventory
// surfaces prints bare through `money.sale` / `money.saleRate`. `fmtMoney`
// stays imported for ONE reason — the daybook and trial balance keep it
// exactly as today (CUR-1 R5a) until the finance portal takes them.
const {
  fmtMoney,
  fmtQty: fmtQtyBase,
} = require('../utils/format');
const money = require('../utils/money');
const supplyDetailsReport = require('../services/supplyDetailsReport');
// MG-1 — Marketing Group Catalog overlay (spec:
// telegram-ops-bot/specs/marketing-group-catalog.md). Only consumed by
// startSupplyRequestFlow today; later commits (MG-2/3) extend its use.
const marketerOverlay = require('../services/marketerOverlay');
const fieldRoles = require('../services/fieldRoles');
const fieldCatalog = require('../services/fieldCatalog');

function fmtQty(n) { return fmtQtyBase(n, { maxFraction: 2 }); }

/**
 * Render a list with the top-N items expanded and the remainder rolled
 * into a single trailing line. Returns:
 *   { text, hasMore: boolean, restCount: number }
 *
 * @param {Array} items
 * @param {number} n         How many top items to show.
 * @param {(item:any, idx:number)=>string} formatItemFn
 * @param {string} [restLabel='item']  Singular noun for the rest line.
 */
function renderTopNWithRest(items, n, formatItemFn, restLabel = 'item') {
  const out = [];
  const limit = Math.min(n, items.length);
  for (let i = 0; i < limit; i++) out.push(formatItemFn(items[i], i));
  const restCount = Math.max(0, items.length - limit);
  return {
    text: out.join('\n'),
    hasMore: restCount > 0,
    restCount,
  };
}

/**
 * One-line legend that appears once at the top of a report so the
 * data rows can drop their unit labels. The money fragment is
 * `money.saleLegend()` (CUR-1: '' today — side B carries no unit), appended
 * only when `hasMoney` is true AND it is non-empty; a legend line that
 * would be empty is omitted.
 *
 * @param {string[]} parts Comma-joined into a single italic legend line.
 * @param {boolean} hasMoney
 * @returns {string}
 */
function buildReportLegend(parts, hasMoney) {
  const xs = parts.slice();
  if (hasMoney) {
    const l = money.saleLegend();
    if (l) xs.push(l);
  }
  if (!xs.length) return '';
  return `_${xs.join(' · ')}_\n`;
}

/**
 * CUR-1 R5 — the one optional legend line of a side-B reply (statement,
 * check_customer, check_balance, Stock Value). '' while `saleLegend()` is ''.
 */
function saleLegendLine() {
  const l = money.saleLegend();
  return l ? `\n_${l}_` : '';
}

const getMaterialInfo = productTypesRepo.getMaterialInfo;
const fmtDate = require('../utils/formatDate');
const { compareWithToday, daysBeforeToday, todayInLagos, lagosDayPlus } = require('../utils/dates');

/** Parse date string to YYYY-MM-DD for ledger range. Supports YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY. */
function parseLedgerDate(str) {
  if (!str || typeof str !== 'string') return null;
  const s = str.trim();
  const ymd = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
  if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  const dmy = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return null;
}

/** Compute next occurrence of a weekday (1=Mon..5=Fri) as YYYY-MM-DD. */
function nextWeekday(dayOfWeek) {
  // TIME-1 — walk forward from the LAGOS day, and build the answer from its
  // parts: the old version read the server weekday and round-tripped through
  // UTC, landing a day early for an hour after Lagos midnight.
  const [y, m, d0] = todayInLagos().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, d0));
  const diff = (dayOfWeek - d.getUTCDay() + 7) % 7 || 7;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().split('T')[0];
}

// ─── Supply Details Reports ─────────────────────────────────────────────────

function valStr(value, isAdmin) {
  return isAdmin ? ` — ${money.sale(value)}` : '';
}
/** Compact admin-only value tail (bare figure, CUR-1 side B). */
function valStrShort(value, isAdmin) {
  return isAdmin ? ` · ${money.sale(value)}` : '';
}
/**
 * Per-ROW money tail for supply reports. Hidden by default to keep
 * data rows scannable (Bales/thans/yds is the operational info); the
 * money still shows up at subtotal and grand-total levels via
 * valStrShort. Brought back per-row when the user taps the
 * "💰 Show prices per row" toggle button (sets showRowMoney=true).
 */
function valStrRow(value, isAdmin, showRowMoney) {
  return (isAdmin && showRowMoney) ? ` · ${money.sale(value)}` : '';
}
/**
 * Per-group inner formatter used by both Customer-wise and Warehouse-
 * wise supply reports. Returns the compact (top-3) block; full block
 * if `expandAll` is true.
 */
function _supplyDetailsGroupBlock(items, isAdmin, expandAll) {
  const byDS = new Map();
  for (const r of items) {
    const key = `${r.design}|${r.shade || '-'}`;
    if (!byDS.has(key)) byDS.set(key, { design: r.design, shade: r.shade || '-', pkgs: new Set(), thans: 0, yards: 0, value: 0 });
    const ds = byDS.get(key);
    ds.pkgs.add(r.packageNo); ds.thans++; ds.yards += r.yards; ds.value += r.yards * r.pricePerYard;
  }
  const dsSorted = [...byDS.values()].sort((a, b) => b.yards - a.yards);
  const limit = expandAll ? dsSorted.length : Math.min(3, dsSorted.length);
  const lines = [];
  for (let i = 0; i < limit; i++) {
    const ds = dsSorted[i];
    lines.push(`  ${ds.design} Shade ${ds.shade}: ${ds.pkgs.size} · ${ds.thans} thans · ${fmtQty(ds.yards)} yds${valStrShort(ds.value, isAdmin)}`);
  }
  const restCount = dsSorted.length - limit;
  return { lines, restCount, totalDesigns: dsSorted.length };
}

/**
 * Render a per-group block of design+shade rows. The Design value is
 * promoted ("pushed up") when consecutive rows share it: only the
 * first row spells the design out; subsequent rows on the same design
 * just show the shade. Compact top-N + "… and N more" + drill-down
 * stays as before. Money per-row is gated by `showRowMoney`.
 */
function _supplyGroupRender({ items, isAdmin, expandAll, showRowMoney }) {
  const byDS = new Map();
  for (const r of items) {
    const key = `${r.design}|${r.shade || '-'}`;
    if (!byDS.has(key)) byDS.set(key, { design: r.design, shade: r.shade || '-', pkgs: new Set(), thans: 0, yards: 0, value: 0 });
    const ds = byDS.get(key);
    ds.pkgs.add(r.packageNo); ds.thans++; ds.yards += r.yards; ds.value += r.yards * r.pricePerYard;
  }
  const dsSorted = [...byDS.values()].sort((a, b) => b.yards - a.yards);
  const limit = expandAll ? dsSorted.length : Math.min(3, dsSorted.length);
  const visible = dsSorted.slice(0, limit);
  const restCount = dsSorted.length - limit;
  let prevDesign = null;
  const lines = visible.map((ds) => {
    const sameAsPrev = ds.design === prevDesign;
    prevDesign = ds.design;
    const tail = valStrRow(ds.value, isAdmin, showRowMoney);
    if (sameAsPrev) {
      return `      Shade ${ds.shade}: ${ds.pkgs.size} Bales · ${ds.thans} thans · ${fmtQty(ds.yards)} yds${tail}`;
    }
    return `   ${ds.design} Shade ${ds.shade}: ${ds.pkgs.size} Bales · ${ds.thans} thans · ${fmtQty(ds.yards)} yds${tail}`;
  });
  return { block: lines.join('\n'), restCount, totalDesigns: dsSorted.length };
}

// Supply Details report builders live in services/supplyDetailsReport.
// Shared helpers (fmtQty, buildReportLegend, valStrShort, valStrRow,
// _supplyGroupRender) stay here as the single source of truth across
// Supply + Sales reports and are injected to avoid a circular require.
const { getSoldItems } = supplyDetailsReport;
const {
  buildDesignWiseReport,
  buildDesignDateWiseReport,
  buildCustomerWiseReport,
  buildWarehouseWiseReport,
} = supplyDetailsReport.createSupplyDetailsReport({
  fmtQty,
  buildReportLegend,
  valStrShort,
  valStrRow,
  supplyGroupRender: _supplyGroupRender,
});

// ─── End Supply Details Reports ─────────────────────────────────────────────

// ─── Inventory Details Reports ──────────────────────────────────────────────

function aggregateShadeRows(items) {
  const byDS = new Map();
  for (const r of items) {
    const key = `${r.design}|${r.shade || '-'}`;
    if (!byDS.has(key)) byDS.set(key, { design: r.design, shade: r.shade || '-', totalPkgs: new Set(), soldPkgs: new Set(), balPkgs: new Set(), totalThans: 0, soldThans: 0, balThans: 0, totalYards: 0, soldYards: 0, balYards: 0, totalValue: 0 });
    const ds = byDS.get(key);
    ds.totalPkgs.add(r.packageNo); ds.totalThans++; ds.totalYards += r.yards; ds.totalValue += r.yards * r.pricePerYard;
    if (r.status === 'sold') { ds.soldPkgs.add(r.packageNo); ds.soldThans++; ds.soldYards += r.yards; }
    else { ds.balPkgs.add(r.packageNo); ds.balThans++; ds.balYards += r.yards; }
  }
  return [...byDS.values()].sort((a, b) => b.balYards - a.balYards);
}

function fmtBar(value, total, label = 'sold') {
  if (!total) return '';
  const pct = Math.round((value / total) * 100);
  const filled = Math.round(pct / 10);
  return '▓'.repeat(filled) + '░'.repeat(10 - filled) + ` ${pct}% ${label}`;
}

/**
 * Render one shade row in compact form. The legend at the top of the
 * report explains what the columns mean, so we omit per-row labels.
 *
 * Format: "  <head>: <bal>/<total> Bales · <yds> yds avail · sold-bar"
 * — but if nothing has been sold (sold yards == 0), we drop the bar
 * and the redundant "<total>" since avail == total.
 */
function _invShadeLineCompact(ds, head) {
  const balPkgs = ds.balPkgs.size;
  const totalPkgs = ds.totalPkgs.size;
  const noSales = (ds.soldYards || 0) === 0;
  if (noSales) {
    // Pre-sale: avail == total, so a single number is enough.
    return `  ${head}: ${balPkgs} · ${fmtQty(ds.balYards)} yds`;
  }
  const bar = fmtBar(ds.soldYards, ds.totalYards);
  return `  ${head}: ${balPkgs}/${totalPkgs} · ${fmtQty(ds.balYards)}/${fmtQty(ds.totalYards)} yds · ${bar}`;
}

function _invGroupSummary(rows) {
  let totalYards = 0, soldYards = 0, balYards = 0;
  const balPkgs = new Set(), totalPkgs = new Set();
  for (const ds of rows) {
    totalYards += ds.totalYards; soldYards += ds.soldYards; balYards += ds.balYards;
    for (const p of ds.balPkgs) balPkgs.add(p);
    for (const p of ds.totalPkgs) totalPkgs.add(p);
  }
  return { totalYards, soldYards, balYards, balPkgs, totalPkgs };
}

function _invSummaryLine(s) {
  const noSales = s.soldYards === 0;
  if (noSales) {
    return `${s.balPkgs.size} Bales · ${fmtQty(s.balYards)} yds`;
  }
  return `${s.balPkgs.size}/${s.totalPkgs.size} Bales · ${fmtQty(s.balYards)}/${fmtQty(s.totalYards)} yds · ${fmtBar(s.soldYards, s.totalYards)}`;
}

function buildInventoryWarehouseReport(allItems, opts = {}) {
  const expandKey = (opts.expand || '').trim().toLowerCase();
  const warehouses = new Map();
  for (const r of allItems) {
    const wh = r.warehouse || 'Unknown';
    if (!warehouses.has(wh)) warehouses.set(wh, []);
    warehouses.get(wh).push(r);
  }
  let text = `📦 *Inventory Details — Warehouse Wise*\n`;
  text += buildReportLegend(['Bales (avail/total)', 'yds (avail/total)', 'sold-%'], false);
  text += '\n';
  const buttons = [];
  let gTotalYards = 0, gSoldYards = 0, gBalYards = 0, gBalPkgs = new Set(), gTotalPkgs = new Set();
  for (const [wh, items] of [...warehouses.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const rows = aggregateShadeRows(items);
    const summary = _invGroupSummary(rows);
    text += `🏭 *${wh}* — ${_invSummaryLine(summary)}\n`;
    const expandThis = expandKey === wh.toLowerCase();
    const limit = expandThis ? rows.length : Math.min(3, rows.length);
    // Promote the Design value when consecutive shade rows share it.
    let prevDesign = null;
    for (let i = 0; i < limit; i++) {
      const ds = rows[i];
      const head = ds.design === prevDesign
        ? `      Shade ${ds.shade}`
        : `   ${ds.design} Shade ${ds.shade}`;
      text += _invShadeLineCompact(ds, head) + '\n';
      prevDesign = ds.design;
    }
    const restCount = rows.length - limit;
    if (restCount > 0) {
      text += `   _… and ${restCount} more shade${restCount > 1 ? 's' : ''}_\n`;
      buttons.push([{ text: `🔍 ${wh} — show all (${rows.length})`, callback_data: `rxw:inv_w:${wh.slice(0, 50)}` }]);
    }
    text += '\n';
    gTotalYards += summary.totalYards; gSoldYards += summary.soldYards; gBalYards += summary.balYards;
    for (const p of summary.balPkgs) gBalPkgs.add(p);
    for (const p of summary.totalPkgs) gTotalPkgs.add(p);
  }
  const grand = { totalYards: gTotalYards, soldYards: gSoldYards, balYards: gBalYards, balPkgs: gBalPkgs, totalPkgs: gTotalPkgs };
  text += `🧮 *Grand Total: ${_invSummaryLine(grand)}*`;
  return { text, keyboard: buttons.length ? { inline_keyboard: buttons } : null };
}

async function buildInventoryDesignReport(allItems, opts = {}) {
  const expandKey = (opts.expand || '').trim().toLowerCase();
  const userId = opts.userId || null;
  const canBase = userId ? pricingService.canSeeBasePrice(userId) : false;

  // PRICE-VIS-C1 — load finalized landed costs once and resolve per
  // design. Cheap (GRN sheet is small) and joined by grn_id back-pointer
  // already on each inventory row.
  let baseByDesign = new Map();
  if (canBase) {
    try {
      const grns = await goodsReceiptsRepository.getAll();
      baseByDesign = pricingService.resolveBasePriceByDesign(allItems, grns);
    } catch (e) {
      logger.warn(`buildInventoryDesignReport: GRN lookup failed, base prices will show pending: ${e.message}`);
    }
  }

  const designs = new Map();
  for (const r of allItems) {
    const key = r.design || 'Unknown';
    if (!designs.has(key)) designs.set(key, []);
    designs.get(key).push(r);
  }
  let text = `📦 *Inventory Details — Design Wise*\n`;
  text += buildReportLegend(['Bales (avail/total)', 'yds (avail/total)', 'sold-%'], false);
  text += '\n';
  const buttons = [];
  const sortedDesigns = [...designs.entries()].sort((a, b) => {
    const balA = a[1].filter((r) => r.status === 'available').reduce((s, r) => s + r.yards, 0);
    const balB = b[1].filter((r) => r.status === 'available').reduce((s, r) => s + r.yards, 0);
    return balB - balA;
  });
  let gTotalYards = 0, gSoldYards = 0, gBalYards = 0, gBalPkgs = new Set(), gTotalPkgs = new Set();
  for (const [design, items] of sortedDesigns) {
    const rows = aggregateShadeRows(items);
    const summary = _invGroupSummary(rows);
    // Design is the group header — already promoted, so per-row only
    // shows shades. Base price is appended ONLY for admins (Phase 1).
    let baseTail = '';
    if (canBase) {
      const bp = baseByDesign.get(String(design).toUpperCase());
      baseTail = bp
        ? ` · Base: ${money.saleRate(bp.lcNgn)}`
        : ' · Base: pending';
    }
    text += `📦 *${design}* — ${_invSummaryLine(summary)}${baseTail}\n`;
    const expandThis = expandKey === design.toLowerCase();
    const limit = expandThis ? rows.length : Math.min(3, rows.length);
    for (let i = 0; i < limit; i++) {
      const ds = rows[i];
      text += _invShadeLineCompact(ds, `   Shade ${ds.shade}`) + '\n';
    }
    const restCount = rows.length - limit;
    if (restCount > 0) {
      text += `   _… and ${restCount} more shade${restCount > 1 ? 's' : ''}_\n`;
      buttons.push([{ text: `🔍 ${design} — show all (${rows.length})`, callback_data: `rxw:inv_d:${design.slice(0, 50)}` }]);
    }
    text += '\n';
    gTotalYards += summary.totalYards; gSoldYards += summary.soldYards; gBalYards += summary.balYards;
    for (const p of summary.balPkgs) gBalPkgs.add(p);
    for (const p of summary.totalPkgs) gTotalPkgs.add(p);
  }
  const grand = { totalYards: gTotalYards, soldYards: gSoldYards, balYards: gBalYards, balPkgs: gBalPkgs, totalPkgs: gTotalPkgs };
  text += `🧮 *Grand Total: ${_invSummaryLine(grand)}*`;
  return { text, keyboard: buttons.length ? { inline_keyboard: buttons } : null };
}

// ─── Sales Report (Interactive) ─────────────────────────────────────────────

// SRP-2 (09-Oct-2026) — the Design Wise builder lives in flows/salesReportFlow.designReport.

function buildSalesCustomerReport(sold, periodLabel, opts = {}) {
  const expandKey = (opts.expand || '').trim().toLowerCase();
  const customers = new Map();
  for (const r of sold) {
    const key = r.soldTo || 'Unknown';
    if (!customers.has(key)) customers.set(key, { items: [], pkgs: new Set(), thans: 0, yards: 0, value: 0 });
    const cg = customers.get(key);
    cg.items.push(r);
    cg.pkgs.add(r.packageNo); cg.thans++; cg.yards += r.yards; cg.value += r.yards * r.pricePerYard;
  }
  const sorted = [...customers.entries()].sort((a, b) => b[1].value - a[1].value);
  let text = `📊 *Sales Report — ${periodLabel} — Customer Wise*\n`;
  text += buildReportLegend(['Bales · thans · yds · value'], true);
  text += '\n';
  if (!sorted.length) {
    return { text: text + 'No sales in this period.', keyboard: null };
  }
  const buttons = [];
  let gPkgs = new Set(), gThans = 0, gYards = 0, gValue = 0;
  let rank = 0;
  for (const [customer, cg] of sorted) {
    rank++;
    text += `${rank}. 👤 *${customer}* — ${cg.pkgs.size} Bales · ${cg.thans} thans · ${fmtQty(cg.yards)} yds · ${money.sale(cg.value)}\n`;
    const expandThis = expandKey === customer.toLowerCase();
    // Sales reports always show money per row — money IS the focus
    // here, unlike Supply reports where it's secondary context.
    const block = _supplyGroupRender({ items: cg.items, isAdmin: true, expandAll: expandThis, showRowMoney: true });
    if (block.block) text += block.block + '\n';
    if (block.restCount > 0) {
      text += `   _… and ${block.restCount} more design${block.restCount > 1 ? 's' : ''}_\n`;
      buttons.push([{ text: `🔍 ${customer} — show all (${block.totalDesigns})`, callback_data: `rxw:sales_c:${(opts.periodKey || '')}|${customer.slice(0, 40)}` }]);
    }
    text += '\n';
    for (const p of cg.pkgs) gPkgs.add(p);
    gThans += cg.thans; gYards += cg.yards; gValue += cg.value;
  }
  text += `🧮 *Grand Total: ${gPkgs.size} Bales · ${gThans} thans · ${fmtQty(gYards)} yds · ${money.sale(gValue)}*`;
  return { text, keyboard: buttons.length ? { inline_keyboard: buttons } : null };
}

// ─── End Inventory & Sales Reports ──────────────────────────────────────────

// ─── Customer CRM Suite ─────────────────────────────────────────────────────

async function buildCustomerTimeline(customerName) {
  const allInv = await inventoryRepository.getAll();
  const sold = allInv.filter((r) => r.status === 'sold' && r.soldTo && r.soldTo.toLowerCase() === customerName.toLowerCase());
  const events = [];

  for (const r of sold) {
    events.push({ date: r.soldDate || r.updatedAt?.slice(0, 10) || '', type: 'Sale', detail: `${r.design} Shade ${r.shade || '-'} | Bale ${r.packageNo} | ${fmtQty(r.yards)} yds — ${money.sale(r.yards * r.pricePerYard)}` });
  }

  try {
    const orders = await ordersRepo.getAll();
    for (const o of orders) {
      if (o.customer.toLowerCase() === customerName.toLowerCase()) {
        events.push({ date: o.created_at?.slice(0, 10) || '', type: `Order (${o.status})`, detail: `${o.order_id} | ${o.design} | Qty: ${o.quantity}` });
      }
    }
  } catch (_) {}

  try {
    const samples = await samplesRepo.getAll();
    for (const s of samples) {
      if (s.customer.toLowerCase() === customerName.toLowerCase()) {
        events.push({ date: s.date_given || s.created_at?.slice(0, 10) || '', type: `Sample (${s.status})`, detail: `${s.sample_id} | ${s.design} Shade ${s.shade || '-'} | Type ${s.sample_type} | ${s.quantity} pcs` });
      }
    }
  } catch (_) {}

  try {
    const ledgerRepo = require('../repositories/ledgerRepository');
    const ledgerRows = await ledgerRepo.getAll();
    for (const e of ledgerRows) {
      if (e.ledger_name && e.ledger_name.toLowerCase() === customerName.toLowerCase() && e.credit > 0) {
        events.push({ date: e.date || '', type: 'Payment', detail: `${money.sale(e.credit)} — ${e.narration || ''}` });
      }
    }
  } catch (_) {}

  events.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return events;
}

async function buildCustomerRanking() {
  const allInv = await inventoryRepository.getAll();
  const sold = allInv.filter((r) => r.status === 'sold' && r.soldTo);
  const customers = new Map();
  for (const r of sold) {
    const name = r.soldTo;
    if (!customers.has(name)) customers.set(name, { pkgs: new Set(), thans: 0, yards: 0, value: 0, lastDate: '', txns: 0 });
    const c = customers.get(name);
    c.pkgs.add(r.packageNo); c.thans++; c.yards += r.yards; c.value += r.yards * r.pricePerYard; c.txns++;
    if (r.soldDate > c.lastDate) c.lastDate = r.soldDate;
  }
  return [...customers.entries()].sort((a, b) => b[1].value - a[1].value);
}

async function buildCustomerPattern(customerName) {
  const allInv = await inventoryRepository.getAll();
  const sold = allInv.filter((r) => r.status === 'sold' && r.soldTo && r.soldTo.toLowerCase() === customerName.toLowerCase());
  if (!sold.length) return null;

  const byDS = new Map();
  let totalPkgs = new Set(), totalYards = 0, totalValue = 0, firstDate = '9999', lastDate = '';
  for (const r of sold) {
    const key = `${r.design}|${r.shade || '-'}`;
    if (!byDS.has(key)) byDS.set(key, { design: r.design, shade: r.shade || '-', pkgs: new Set(), thans: 0, yards: 0, value: 0 });
    const ds = byDS.get(key);
    ds.pkgs.add(r.packageNo); ds.thans++; ds.yards += r.yards; ds.value += r.yards * r.pricePerYard;
    totalPkgs.add(r.packageNo); totalYards += r.yards; totalValue += r.yards * r.pricePerYard;
    if (r.soldDate && r.soldDate < firstDate) firstDate = r.soldDate;
    if (r.soldDate && r.soldDate > lastDate) lastDate = r.soldDate;
  }

  return {
    items: [...byDS.values()].sort((a, b) => b.value - a.value),
    totalPkgs: totalPkgs.size, totalYards, totalValue, totalThans: sold.length,
    firstDate: firstDate === '9999' ? '-' : firstDate, lastDate: lastDate || '-',
  };
}

async function getInactiveCustomers(daysThreshold = 30) {
  const allInv = await inventoryRepository.getAll();
  const sold = allInv.filter((r) => r.status === 'sold' && r.soldTo);
  const customers = new Map();
  for (const r of sold) {
    const name = r.soldTo;
    if (!customers.has(name)) customers.set(name, { lastDate: '', lastAction: 'Sale' });
    const c = customers.get(name);
    if (r.soldDate > c.lastDate) { c.lastDate = r.soldDate; c.lastAction = 'Sale'; }
  }
  const cutoffStr = lagosDayPlus(-daysThreshold);  // TIME-1 — Lagos day
  return [...customers.entries()]
    .filter(([, c]) => c.lastDate && c.lastDate < cutoffStr)
    .map(([name, c]) => ({ name, lastDate: c.lastDate, lastAction: c.lastAction, daysAgo: Math.floor((Date.now() - new Date(c.lastDate).getTime()) / 86400000) }))
    .sort((a, b) => b.daysAgo - a.daysAgo);
}

// ─── End Customer CRM Suite ─────────────────────────────────────────────────

// ─── Sample Flow Helpers ────────────────────────────────────────────────────

async function handleUpdatePriceFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'update_price_flow') return false;
  const trimmed = text.trim();
  if (trimmed.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '❌ Update Price cancelled.');
    return true;
  }
  if (session.step === 'price_custom') {
    const n = parseFloat(trimmed.replace(/[^\d.]/g, ''));
    if (!Number.isFinite(n) || n <= 0) {
      await bot.sendMessage(chatId, 'Please enter a valid positive number (e.g. 1500):');
      return true;
    }
    session.newPrice = n;
    session.step = 'confirm';
    sessionStore.set(userId, session);
    await showUpdatePriceConfirm(bot, chatId, userId);
    return true;
  }
  return false;
}

async function handleAddNoteFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'add_note_flow') return false;
  const trimmed = text.trim();
  if (trimmed.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '❌ Note cancelled.');
    return true;
  }
  if (session.step === 'note_text') {
    if (trimmed.length < 2) {
      await bot.sendMessage(chatId, 'Note is too short. Type the note or "cancel":');
      return true;
    }
    await customerNotesRepo.append({ customer: session.customer, note: trimmed, created_by: userId });
    sessionStore.clear(userId);
    await bot.sendMessage(chatId,
      `✅ Note added for *${session.customer}*:\n_${trimmed}_`,
      { parse_mode: 'Markdown' });
    return true;
  }
  return false;
}

async function handleAddBankFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'add_bank_flow') return false;
  const trimmed = text.trim();
  if (trimmed.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    if (session.flowMessageId) {
      await showBankManager(bot, chatId, userId, session.flowMessageId);
    }
    return true;
  }
  // BANK-2 (owner 21-Jul): two accounts at one bank need distinct entries.
  // Step 1 = bank name; step 2 = account name (or 'skip' for a bare bank).
  // The combined "BANK — ACCOUNT" string is one BANK_LIST entry, so every
  // surface that reads the list (sale-approval chips, receipts, invoices,
  // ledger) shows the exact receiving account with zero migration.
  // ('name' kept as an alias so an in-flight pre-deploy session survives.)
  if (session.step === 'bank' || session.step === 'name') {
    if (trimmed.length < 2) {
      await bot.sendMessage(chatId, 'Bank name too short, please re-enter:');
      return true;
    }
    session.bankName = trimmed;
    session.step = 'account';
    sessionStore.set(userId, session);
    // BANK-3 (owner 23-Aug): "OPAY is a Bank addition, not an account under
    // a bank." Skipping step 2 used to need the typed magic word `skip` —
    // invisible, and against the tap-first rule — so the Office user typed
    // the bank name again and got the nonsense entry "OPAY — OPAY". The
    // bank-only path is a BUTTON now; typing skip still works.
    await bot.sendMessage(chatId,
      `🏦 *Step 2 of 2* — enter the ACCOUNT name at *${trimmed}* (e.g. \`MAMA KAFAYA ENT\`).\n\n_No separate account under this bank? Tap below._`,
      {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          [{ text: `⏭ Bank only — just ${trimmed}`, callback_data: 'bkonly:0' }],
          [{ text: '❌ Cancel', callback_data: 'bkback:0' }],
        ] },
      });
    return true;
  }
  if (session.step === 'account') {
    const isSkip = trimmed.toLowerCase() === 'skip';
    if (!isSkip && trimmed.length < 2) {
      await bot.sendMessage(chatId, 'Account name too short — re-enter, or type "skip":');
      return true;
    }
    // BANK-3 — "OPAY at bank OPAY" is nobody's intent: collapse it to the
    // plain bank rather than storing the duplicate as a named account.
    const bankKey = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const sameAsBank = bankKey(trimmed) === bankKey(session.bankName);
    const entry = (isSkip || sameAsBank) ? session.bankName : `${session.bankName} — ${trimmed}`;
    // Dedupe check against current list before queuing approval.
    const all = await settingsRepo.getAll();
    const existing = (all.BANK_LIST || '').split(',').map((b) => b.trim().toLowerCase()).filter(Boolean);
    if (existing.includes(entry.toLowerCase())) {
      await bot.sendMessage(chatId, `⚠️ "${entry}" already exists. Enter a different account name or type "cancel".`);
      return true;
    }

    const requestId = genId();
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, audit: false, userId: userId,
      actionJSON: { action: 'add_bank', bank_name: entry },
      riskReason: 'New bank addition requires admin approval',
    });
    if (!raised.created) return true;
    await auditLogRepository.append('approval_queued', { requestId, reason: 'add_bank', bank: entry }, userId);

    if (session.flowMessageId) {
      await bot.editMessageText(
        `🏦 *Add Bank Account — submitted*\n\nEntry: *${entry}*\n\n⏳ Waiting for admin approval.\nRequest: \`${requestId}\``,
        { chat_id: chatId, message_id: session.flowMessageId, parse_mode: 'Markdown' },
      ).catch(() => {});
    }
    const userLabel = await getRequesterDisplayName(userId, null);
    await approvalEvents.notifyAdminsApprovalRequest(
      bot, requestId, userLabel,
      (isSkip || sameAsBank)
        ? `Add Bank\nBank: ${entry}`
        : `Add Bank Account\nEntry: ${entry}\nBank: ${session.bankName}\nAccount: ${trimmed}`,
      'New bank addition requires admin approval',
      config.access.adminIds.includes(userId) ? userId : undefined,
    );
    sessionStore.clear(userId);
    return true;
  }
  return false;
}

async function handleAddCustomerFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'add_customer_flow') return false;

  const trimmed = text.trim();

  if (trimmed.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    if (session.flowMessageId) {
      await bot.editMessageText('❌ Add-customer flow cancelled.', {
        chat_id: chatId, message_id: session.flowMessageId,
      }).catch(() => {});
    } else {
      await bot.sendMessage(chatId, '❌ Add-customer flow cancelled.');
    }
    await returnToHeldFlow(bot, chatId, userId, session); // CON-2 — back to the flow it came from
    return true;
  }

  // P3 — admin Quick Add: parse "Name, Phone, [Address]" in one shot and
  // write directly via crmService (no approval queue; admin executes).
  if (session.step === 'quick_add') {
    if (!config.access.adminIds.includes(userId)) {
      await bot.sendMessage(chatId, 'Quick Add is admin-only.');
      return true;
    }
    // ACA-1 — the switch moved to two admins while this step was open:
    // nothing is written; the full form takes the name from here.
    if ((await require('../services/customerApprovals').count()) >= 2) {
      session.step = 'name';
      sessionStore.set(userId, session);
      await bot.sendMessage(chatId, quickAddClosed());
      return true;
    }
    const parsed = parseQuickAddCustomerLine(trimmed);
    if (!parsed.ok) {
      await bot.sendMessage(chatId, `⚠️ ${parsed.error}\nTry again or tap Cancel.`);
      return true;
    }
    const cust = {
      name: parsed.name, phone: parsed.phone, address: parsed.address,
      category: 'Standard', credit_limit: 0, payment_terms: 'COD', notes: '',
    };
    try {
      // CUS-2 — a name/alias collision used to be silently discarded while
      // this handler still announced "Customer added". Surface it instead.
      const addRes = await crmService.addCustomer(cust);
      if (!addRes || addRes.status !== 'created') {
        const ex = (addRes && addRes.customer) || {};
        await bot.sendMessage(chatId,
          `⚠️ *${cust.name}* already exists${ex.name && ex.name !== cust.name ? ` (as *${ex.name}*)` : ''}${ex.customer_id ? ` — ${ex.customer_id}` : ''}. Nothing was created.\nRe-type a different name or tap Cancel.`,
          { parse_mode: 'Markdown' });
        return true;
      }
      // CON-1 (owner, 15-Aug-2026) — one person, one entry. Quick Add
      // wrote the Customers row and stopped, so an admin's one-liner
      // produced a customer with no node in the network — the same
      // split-brain the approval door was fixed for. Mirror the
      // `add_contact` executor's customer branch: CRM row + bound node.
      // Fire-and-forget: the customer already exists at this point, so a
      // node failure must not report the add as failed.
      try {
        const contactsRepo = require('../repositories/contactsRepository');
        await contactsRepo.append({
          name: cust.name, phone: cust.phone || '', type: 'customer',
          address: cust.address || '', notes: '',
          customer_id: addRes.customer.customer_id, updated_by: String(userId),
        });
      } catch (nodeErr) {
        logger.error(`Quick add: contacts node failed for ${cust.name}: ${nodeErr.message}`);
      }
    } catch (e) {
      logger.error(`Quick add customer failed: ${e.message}`);
      await bot.sendMessage(chatId, `❌ Failed to save: ${e.message}`);
      return true;
    }
    sessionStore.clear(userId);
    const summary = `✅ *Customer added*\nName: *${cust.name}*${cust.phone ? '\nPhone: ' + cust.phone : ''}${cust.address ? '\nAddress: ' + cust.address : ''}\n_Defaults: category=Standard · credit=0 · terms=COD · status=active. Edit later from Customer Details._`;
    if (session.flowMessageId) {
      await bot.editMessageText(summary, {
        chat_id: chatId, message_id: session.flowMessageId, parse_mode: 'Markdown',
      }).catch(() => bot.sendMessage(chatId, summary, { parse_mode: 'Markdown' }));
    } else {
      await bot.sendMessage(chatId, summary, { parse_mode: 'Markdown' });
    }
    return true;
  }

  if (session.step === 'name') {
    if (trimmed.length < 2) {
      await bot.sendMessage(chatId, 'Name too short, please re-enter:');
      return true;
    }
    // CON-2 — every CUSTOMER entry, from the CRM tile or from inside a
    // flow, is refused HERE when creation is frozen or the name already
    // belongs to a customer — before six more questions are answered.
    if (personTypeIsCustomer(session)) {
      const gate = await checkCustomerCreationGate(trimmed);
      if (!gate.ok) {
        // TRF-25 — inside a transfer, a name that already exists carries the
        // way forward for a customer who is not in this person's list.
        const heldMeta = session.held && HELD_FLOWS[session.held.flow];
        if (gate.exists && heldMeta && heldMeta.carriesOn) {
          await bot.sendMessage(chatId, `${gate.head}\nNot in your list? Tap 📨 Name later: an admin names them.`, {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: [[{ text: '📨 Name later', callback_data: 'acb:later' }], [{ text: '⬅ Back to customers', callback_data: 'acb:held' }]] },
          });
          return true;
        }
        await bot.sendMessage(chatId, gate.message, { parse_mode: 'Markdown' });
        return true;
      }
    }
    session.name = trimmed;
    session.step = 'phone';
    sessionStore.set(userId, session);
    await showAddCustomerPhoneStep(bot, chatId, userId);
    return true;
  }

  if (session.step === 'phone') {
    session.phone = trimmed;
    // PRS-1 — a prospect goes from the phone straight to the business card.
    if (session.prospect) {
      sessionStore.set(userId, session);
      await showAddProspectCardStep(bot, chatId, userId);
      return true;
    }
    session.step = 'address';
    sessionStore.set(userId, session);
    await showAddCustomerAddressStep(bot, chatId, userId);
    return true;
  }

  // PRS-1 — the card step takes a photo, never words.
  if (session.step === 'card' && session.prospect) {
    await bot.sendMessage(chatId, session.phone
      ? '📇 Send the business card as a photo, or tap ⏭ Skip card.'
      : '📇 Send the business card as a photo, or tap ⬅️ Back to enter the phone number.');
    return true;
  }

  if (session.step === 'address') {
    session.address = trimmed;
    sessionStore.set(userId, session);
    await showAddPersonAfterAddress(bot, chatId, userId);
    return true;
  }

  if (session.step === 'credit_custom') {
    const n = parseInt(trimmed.replace(/[^\d]/g, ''), 10);
    if (!Number.isFinite(n) || n < 0) {
      await bot.sendMessage(chatId, 'Please enter a valid non-negative number (e.g. 75000):');
      return true;
    }
    session.credit_limit = n;
    session.step = 'payment_terms';
    sessionStore.set(userId, session);
    await showAddCustomerPaymentTermsStep(bot, chatId, userId);
    return true;
  }

  if (session.step === 'payment_terms_custom') {
    session.payment_terms = trimmed || 'COD';
    session.step = 'notes';
    sessionStore.set(userId, session);
    await showAddCustomerNotesStep(bot, chatId, userId);
    return true;
  }

  if (session.step === 'notes') {
    session.notes = trimmed;
    sessionStore.set(userId, session);
    await showAddCustomerStoreStepOrConfirm(bot, chatId, userId); // CRM-R1
    return true;
  }

  return false;
}

async function handleSampleFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'sample_flow') return false;

  if (text.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, 'Sample request cancelled.');
    return true;
  }

  /* ─── Button-flow text step: custom qty ───
   * CON-2 (19-Nov-2026) — the private new-customer name / phone steps that
   * lived here are gone: ➕ Add New Customer opens the one ➕ Add Contact
   * door (startAddCustomerHeld). */
  if (session.step === 'quantity_custom') {
    const qty = text.trim();
    if (!qty || isNaN(Number(qty)) || Number(qty) <= 0) {
      await bot.sendMessage(chatId, 'Please enter a valid positive number.');
      return true;
    }
    session.quantity = qty;
    session.step = 'type';
    sessionStore.set(userId, session);
    await showSampleTypePicker(bot, chatId, userId);
    return true;
  }

  /* ─── Legacy text-flow steps (text intent starts the flow) ─── */
  // CUS-1 — typing SEARCHES the official list; it can never invent a name.
  if (session.step === 'customer_new') {
    const picked = await resolveCustomerTyped(bot, chatId, userId, session, text);
    if (!picked.ok) return true;
    session.customer = picked.customer.name;
    session.customerId = picked.customer.customer_id;
    session.step = 'quantity';
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, `Customer: *${session.customer}*\n\nHow many sample pieces?`, { parse_mode: 'Markdown' });
    return true;
  }

  if (session.step === 'quantity') {
    const qty = text.trim();
    if (!qty || isNaN(Number(qty)) || Number(qty) <= 0) {
      await bot.sendMessage(chatId, 'Please enter a valid positive number.');
      return true;
    }
    session.quantity = qty;
    session.step = 'followup';
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, 'Follow-up date (DD-MM-YYYY or YYYY-MM-DD):');
    return true;
  }

  if (session.step === 'followup') {
    const parsed = parseLedgerDate(text.trim());
    if (!parsed) {
      await bot.sendMessage(chatId, 'Could not parse date. Use DD-MM-YYYY or YYYY-MM-DD.');
      return true;
    }
    session.followup_date = parsed;
    session.step = 'confirm';
    sessionStore.set(userId, session);
    let summary = `*Sample Request Summary*\n\n`;
    summary += `Design: ${session.design}${session.shade ? ' Shade ' + session.shade : ''}\n`;
    summary += `Type: ${session.sample_type}\n`;
    summary += `Customer: ${session.customer}\n`;
    summary += `Quantity: ${session.quantity} pcs\n`;
    summary += `Follow-up: ${session.followup_date}\n`;
    const keyboard = { inline_keyboard: [[
      { text: '✅ Submit for Approval', callback_data: 'smpconf:1' },
      { text: '❌ Cancel', callback_data: 'smpcanc:1' },
    ]] };
    await bot.sendMessage(chatId, summary, { parse_mode: 'Markdown', reply_markup: keyboard });
    return true;
  }

  return false;
}

function buildSampleStatusReport(samples, title) {
  if (!samples.length) return `${title}\n\nNo active samples found.`;
  const byCustomer = new Map();
  for (const s of samples) {
    if (!byCustomer.has(s.customer)) byCustomer.set(s.customer, []);
    byCustomer.get(s.customer).push(s);
  }
  let text = `${title}\n\n`;
  for (const [customer, list] of byCustomer) {
    text += `👤 *${customer}*\n`;
    for (const s of list) {
      const daysAgo = Math.floor((Date.now() - new Date(s.date_given).getTime()) / 86400000);
      text += `  ${s.sample_id}: ${s.design}${s.shade ? ' Shade ' + s.shade : ''} | Type ${s.sample_type} | ${s.quantity} pcs | ${daysAgo}d ago | Follow-up: ${s.followup_date || '-'}\n`;
    }
    text += '\n';
  }
  text += `*Total: ${samples.length} active samples with ${byCustomer.size} customers*`;
  return text;
}

// ─── End Sample Flow Helpers ────────────────────────────────────────────────

/* ─── Reusable Report Senders ──────────────────────────────────────────────
 * These wrap the report-building helpers above so the same logic can be
 * invoked from BOTH typed text intents AND inline-keyboard callbacks.
 * Keeping them here (co-located with the builders) avoids duplicating the
 * rendering logic across `handleMessage` and `handleCallbackQuery`.
 */

function _hist_monthKey(dateStr) {
  if (!dateStr) return 'unknown';
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return dateStr.slice(0, 7);
  const t = new Date(dateStr);
  if (!isNaN(t.getTime())) return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`;
  return 'unknown';
}
function _hist_dayOf(dateStr) {
  if (!dateStr) return '--';
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return dateStr.slice(8, 10);
  const t = new Date(dateStr);
  if (!isNaN(t.getTime())) return String(t.getDate()).padStart(2, '0');
  return '--';
}

async function sendCustomerHistoryReport(bot, chatId, customerName, opts = {}) {
  const expandAll = !!opts.expand;
  const events = await buildCustomerTimeline(customerName);
  if (!events.length) {
    const emptyText = `No interaction history found for "${customerName}".`;
    const emptyKb = (opts.extraButtons && opts.extraButtons.length)
      ? { reply_markup: { inline_keyboard: opts.extraButtons } } : {};
    if (opts.editMessageId) {
      await editOrSend(bot, chatId, opts.editMessageId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    } else {
      await bot.sendMessage(chatId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    }
    return;
  }

  // Pull raw sales rows so we can (a) compute accurate lifetime/recent totals
  // and (b) collapse multi-package same-day buys into a single line.
  const allInv = await inventoryRepository.getAll();
  const sold = allInv.filter(
    (r) => r.status === 'sold' && r.soldTo && r.soldTo.toLowerCase() === customerName.toLowerCase(),
  );

  const totalPkgs = new Set(sold.map((r) => r.packageNo)).size;
  const totalYards = sold.reduce((s, r) => s + (r.yards || 0), 0);
  const totalValue = sold.reduce((s, r) => s + (r.yards || 0) * (r.pricePerYard || 0), 0);

  const cutoff30 = Date.now() - 30 * 86400000;
  const recentSold = sold.filter((r) => {
    const t = r.soldDate ? new Date(r.soldDate).getTime() : NaN;
    return Number.isFinite(t) && t >= cutoff30;
  });
  const recentYards = recentSold.reduce((s, r) => s + (r.yards || 0), 0);
  const recentValue = recentSold.reduce((s, r) => s + (r.yards || 0) * (r.pricePerYard || 0), 0);
  const recentTrips = new Set(recentSold.map((r) => r.soldDate)).size;

  const soldDates = sold.map((r) => r.soldDate).filter(Boolean).sort();
  const firstSoldDate = soldDates[0];
  const lastSoldDate = soldDates[soldDates.length - 1];

  const lastMs = events[0].date ? new Date(events[0].date).getTime() : NaN;
  const lastAgo = Number.isFinite(lastMs)
    ? `${Math.floor((Date.now() - lastMs) / 86400000)} days ago`
    : '—';

  // ─── Header: at-a-glance summary ─────────────────────────────────────────
  let out = `👤 *${customerName}*\n`;
  if (opts.topLine) out += `${opts.topLine}\n`; // CRM-R1
  if (firstSoldDate && lastSoldDate) {
    out += `🗓 Active: ${fmtDate(firstSoldDate)} → ${fmtDate(lastSoldDate)}\n`;
  }
  out += `💰 Lifetime: ${totalPkgs} Bales, ${fmtQty(totalYards)} yds`;
  out += totalValue > 0 ? ` — ${money.sale(totalValue)}\n` : `\n`;
  if (recentSold.length > 0) {
    out += `📈 Last 30d: ${recentTrips} trip${recentTrips > 1 ? 's' : ''}, ${fmtQty(recentYards)} yds`;
    out += recentValue > 0 ? ` — ${money.sale(recentValue)}\n` : `\n`;
  }
  out += `⏰ Last activity: ${lastAgo}\n\n`;

  // ─── Collapse sales: one line per (date + design + shade) ────────────────
  const soldByKey = new Map();
  for (const r of sold) {
    const key = `${r.soldDate}|${r.design}|${r.shade || '-'}`;
    if (!soldByKey.has(key)) {
      soldByKey.set(key, { date: r.soldDate, design: r.design, shade: r.shade || '-', pkgs: new Set(), yards: 0, value: 0 });
    }
    const g = soldByKey.get(key);
    g.pkgs.add(r.packageNo);
    g.yards += r.yards || 0;
    g.value += (r.yards || 0) * (r.pricePerYard || 0);
  }
  const collapsedSales = [...soldByKey.values()].map((g) => {
    const pkgTxt = `${g.pkgs.size} Bale${g.pkgs.size > 1 ? 's' : ''}`;
    const valueTxt = g.value > 0 ? ` — ${money.sale(g.value)}` : '';
    return {
      date: g.date,
      kind: 'sale',
      text: `Bought ${pkgTxt} of ${g.design} Shade ${g.shade} — ${fmtQty(g.yards)} yds${valueTxt}`,
    };
  });

  // ─── Non-sale events in plain language ───────────────────────────────────
  const otherEvents = events
    .filter((e) => !e.type.startsWith('Sale'))
    .map((e) => {
      let kind, text;
      if (e.type.startsWith('Payment')) { kind = 'pay'; text = `Paid ${e.detail}`; }
      else if (e.type.startsWith('Order')) {
        const status = (e.type.match(/\(([^)]+)\)/) || [])[1] || 'pending';
        const verb = status === 'delivered' ? 'Order delivered'
                   : status === 'accepted' ? 'Order accepted'
                   : status === 'cancelled' ? 'Order cancelled'
                   : 'Order placed';
        kind = 'order';
        text = `${verb} — ${e.detail}`;
      } else if (e.type.startsWith('Sample')) {
        const status = (e.type.match(/\(([^)]+)\)/) || [])[1] || 'given';
        kind = 'sample';
        text = `Sample ${status} — ${e.detail}`;
      } else {
        kind = 'other';
        text = `${e.type}: ${e.detail}`;
      }
      return { date: e.date, kind, text };
    });

  const allItems = [...collapsedSales, ...otherEvents]
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  // ─── Group by month for easy scanning ────────────────────────────────────
  const byMonth = new Map();
  for (const item of allItems) {
    const mk = _hist_monthKey(item.date);
    if (!byMonth.has(mk)) byMonth.set(mk, []);
    byMonth.get(mk).push(item);
  }

  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  // Compact default: 10 most-recent interactions; expand button reveals
  // up to 30 (the previous default). True expand-all bypasses both.
  const MAX_ITEMS = expandAll ? Infinity : 10;
  let shown = 0;
  for (const [mk, items] of byMonth) {
    if (shown >= MAX_ITEMS) break;
    let label;
    if (mk === 'unknown') {
      label = 'Older';
    } else {
      const [y, m] = mk.split('-');
      label = `${MONTHS[parseInt(m, 10) - 1]} ${y}`;
    }
    out += `*${label}*\n`;
    for (const item of items) {
      if (shown >= MAX_ITEMS) break;
      const icon = item.kind === 'sale' ? '💰'
        : item.kind === 'pay' ? '💳'
        : item.kind === 'order' ? '📦'
        : item.kind === 'sample' ? '🧪'
        : '📌';
      out += `${icon} ${_hist_dayOf(item.date)}  ${item.text}\n`;
      shown++;
    }
    out += `\n`;
  }

  const totalItems = allItems.length;
  const hidden = totalItems - shown;
  if (hidden > 0) out += `_…and ${hidden} earlier interaction${hidden > 1 ? 's' : ''}_\n`;
  out += `*${totalItems} total interaction${totalItems > 1 ? 's' : ''}*`;

  const baseRows = (hidden > 0)
    ? [[{ text: `🔍 Show all ${totalItems}`, callback_data: `rxw:hist:${customerName.slice(0, 50)}` }]]
    : [];
  const allRows = [...baseRows, ...(opts.extraButtons || [])];
  const sendOpts = { parse_mode: 'Markdown' };
  if (allRows.length) sendOpts.reply_markup = { inline_keyboard: allRows };

  if (opts.editMessageId) {
    await editOrSend(bot, chatId, opts.editMessageId, out, sendOpts);
  } else {
    await sendLong(bot, chatId, out, sendOpts);
  }
}

async function sendCustomerPatternReport(bot, chatId, customerName, opts = {}) {
  const expandAll = !!opts.expand;
  const pattern = await buildCustomerPattern(customerName);
  if (!pattern) {
    const emptyText = `No purchase data found for "${customerName}".`;
    const emptyKb = (opts.extraButtons && opts.extraButtons.length)
      ? { reply_markup: { inline_keyboard: opts.extraButtons } } : {};
    if (opts.editMessageId) {
      await editOrSend(bot, chatId, opts.editMessageId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    } else {
      await bot.sendMessage(chatId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    }
    return;
  }
  const hasPrices = pattern.totalValue > 0;
  const rankBasis = hasPrices ? pattern.totalValue : pattern.totalYards;
  const sortedItems = hasPrices
    ? pattern.items
    : [...pattern.items].sort((a, b) => b.yards - a.yards);

  let out = `🔍 *Purchase Pattern — ${customerName}*\n`;
  if (opts.topLine) out += `${opts.topLine}\n`; // CRM-R1
  out += buildReportLegend(['Bales · yds · share-of-total'], hasPrices);
  out += '\n';
  out += `📅 ${fmtDate(pattern.firstDate) || pattern.firstDate} → ${fmtDate(pattern.lastDate) || pattern.lastDate}\n`;
  out += `📊 Lifetime: ${pattern.totalPkgs} · ${pattern.totalThans} thans · ${fmtQty(pattern.totalYards)} yds`;
  out += hasPrices ? ` · ${money.sale(pattern.totalValue)}\n\n` : `\n_(no price data)_\n\n`;
  out += hasPrices ? `*Preferred items (by value):*\n` : `*Preferred items (by volume):*\n`;

  // Compact view: top 5 designs + roll up remainder into "Other (N)"
  const TOP = 5;
  const limit = expandAll ? sortedItems.length : Math.min(TOP, sortedItems.length);
  for (let i = 0; i < limit; i++) {
    const ds = sortedItems[i];
    const thisMetric = hasPrices ? ds.value : ds.yards;
    const pct = rankBasis > 0 ? Math.round((thisMetric / rankBasis) * 100) : 0;
    const valueStr = hasPrices ? ` · ${money.sale(ds.value)}` : '';
    out += `${i + 1}. ${ds.design} Shade ${ds.shade}: ${ds.pkgs.size} · ${fmtQty(ds.yards)} yds${valueStr} (${pct}%)\n`;
  }
  const restItems = sortedItems.slice(limit);
  const buttons = [];
  if (restItems.length > 0) {
    // Roll up the rest into a single "Other" line so users still see
    // the remainder's aggregate weight.
    const restAgg = { pkgs: new Set(), yards: 0, value: 0 };
    for (const ds of restItems) {
      for (const p of ds.pkgs) restAgg.pkgs.add(p);
      restAgg.yards += ds.yards;
      restAgg.value += ds.value;
    }
    const otherMetric = hasPrices ? restAgg.value : restAgg.yards;
    const otherPct = rankBasis > 0 ? Math.round((otherMetric / rankBasis) * 100) : 0;
    const valueStr = hasPrices ? ` · ${money.sale(restAgg.value)}` : '';
    out += `…  Other (${restItems.length} more): ${restAgg.pkgs.size} · ${fmtQty(restAgg.yards)} yds${valueStr} (${otherPct}%)\n`;
    buttons.push([{ text: `🔍 Show all ${sortedItems.length}`, callback_data: `rxw:pat:${customerName.slice(0, 50)}` }]);
  }

  const top = sortedItems[0];
  if (top) {
    const topMetric = hasPrices ? top.value : top.yards;
    const topPct = rankBasis > 0 ? Math.round((topMetric / rankBasis) * 100) : 0;
    out += `\n*Top: ${top.design} Shade ${top.shade} (${topPct}% of ${hasPrices ? 'value' : 'volume'})*`;
  }
  const allRows = [...buttons, ...(opts.extraButtons || [])];
  const sendOpts = { parse_mode: 'Markdown' };
  if (allRows.length) sendOpts.reply_markup = { inline_keyboard: allRows };
  if (opts.editMessageId) {
    await editOrSend(bot, chatId, opts.editMessageId, out, sendOpts);
  } else {
    await sendLong(bot, chatId, out, sendOpts);
  }
}

async function sendCustomerNotesReport(bot, chatId, customerName, opts = {}) {
  const expandAll = !!opts.expand;
  const notes = await customerNotesRepo.getByCustomer(customerName);
  if (!notes.length) {
    const emptyText = `No notes found for "${customerName}". Add with: "Note for ${customerName}: your note here"`;
    const emptyKb = (opts.extraButtons && opts.extraButtons.length)
      ? { reply_markup: { inline_keyboard: opts.extraButtons } } : {};
    if (opts.editMessageId) {
      await editOrSend(bot, chatId, opts.editMessageId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    } else {
      await bot.sendMessage(chatId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    }
    return;
  }
  // Compact default: latest 5; expand-all reveals all (was 15).
  const LIMIT = expandAll ? notes.length : 5;
  let out = `📝 *Notes for ${customerName}* (${notes.length})\n\n`;
  if (opts.topLine) out += `${opts.topLine}\n`; // CRM-R1
  const visible = notes.slice(-LIMIT).reverse(); // newest first
  for (const n of visible) {
    out += `• ${fmtDate(n.created_at) || '-'}: ${n.note}\n`;
  }
  const hidden = notes.length - visible.length;
  const buttons = [];
  if (hidden > 0) {
    out += `\n_…and ${hidden} earlier note${hidden > 1 ? 's' : ''}_`;
    buttons.push([{ text: `🔍 Show all ${notes.length}`, callback_data: `rxw:notes:${customerName.slice(0, 50)}` }]);
  }
  const allRows = [...buttons, ...(opts.extraButtons || [])];
  const sendOpts = { parse_mode: 'Markdown' };
  if (allRows.length) sendOpts.reply_markup = { inline_keyboard: allRows };
  if (opts.editMessageId) {
    await editOrSend(bot, chatId, opts.editMessageId, out, sendOpts);
  } else {
    await sendLong(bot, chatId, out, sendOpts);
  }
}

async function sendCustomerRankingReport(bot, chatId, opts = {}) {
  const page = Number.isFinite(opts.page) ? opts.page : 0; // 0 = top 10, 1 = 11-20, …
  const PAGE_SIZE = 10;
  const ranked = await buildCustomerRanking();
  if (!ranked.length) {
    const emptyText = 'No sales data found.';
    const emptyKb = (opts.extraButtons && opts.extraButtons.length)
      ? { reply_markup: { inline_keyboard: opts.extraButtons } } : {};
    if (opts.editMessageId) {
      await editOrSend(bot, chatId, opts.editMessageId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    } else {
      await bot.sendMessage(chatId, opts.topLine ? `${opts.topLine}\n${emptyText}` : emptyText, emptyKb); // CRM-R1
    }
    return;
  }
  const topValue = ranked[0][1].value;
  const start = page * PAGE_SIZE;
  const slice = ranked.slice(start, start + PAGE_SIZE);
  if (!slice.length) {
    await bot.sendMessage(chatId, `No customers on page ${page + 1}.`);
    return;
  }
  let out = page === 0
    ? `🏆 *Customer Ranking — Top ${PAGE_SIZE} by Value*\n`
    : `🏆 *Customer Ranking — #${start + 1}-${start + slice.length} by Value*\n`;
  out += `_Bar = % of #1 buyer (${money.sale(topValue)})_\n\n`;
  const medals = ['🥇', '🥈', '🥉'];
  let rank = start;
  for (const [name, c] of slice) {
    const medal = rank < 3 ? medals[rank] : `${rank + 1}.`;
    const lastMs = c.lastDate ? new Date(c.lastDate).getTime() : NaN;
    const daysAgo = Number.isFinite(lastMs)
      ? `${Math.floor((Date.now() - lastMs) / 86400000)}d ago`
      : (c.lastDate ? fmtDate(c.lastDate) : '—');
    out += `${medal} *${name}* — ${c.pkgs.size} · ${c.thans} thans · ${fmtQty(c.yards)} yds · ${money.sale(c.value)} · ${daysAgo}\n`;
    out += `   ${fmtBar(c.value, topValue, 'of #1')}\n\n`;
    rank++;
  }
  const grandValue = ranked.reduce((s, [, c]) => s + c.value, 0);
  out += `*Total: ${ranked.length} customers · ${money.sale(grandValue)}*`;

  const buttons = [];
  const navRow = [];
  // When called from inside the unified customer-details card we route
  // pagination back through the cd: prefix so the message keeps editing
  // in place; the legacy rxw: path stays the default.
  const pageCb = opts.pageCallbackPrefix || 'rxw:rank';
  if (page > 0) navRow.push({ text: '⬅️ Prev', callback_data: `${pageCb}:${page - 1}` });
  if (start + slice.length < ranked.length) navRow.push({ text: 'Next ➡️', callback_data: `${pageCb}:${page + 1}` });
  if (navRow.length) buttons.push(navRow);
  if (opts.extraButtons && opts.extraButtons.length) {
    buttons.push(...opts.extraButtons);
  } else {
    buttons.push(menuNav.backToMenuRow());
  }
  const sendOpts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: buttons } };
  if (opts.editMessageId) {
    await editOrSend(bot, chatId, opts.editMessageId, out, sendOpts);
  } else {
    await sendLong(bot, chatId, out, sendOpts);
  }
}

async function sendSampleStatusReport(bot, chatId, options = {}) {
  // Back-compat: a plain string arg used to mean `design`.
  if (typeof options === 'string') options = { design: options };
  const { design = null, daysBack = null } = options || {};

  let samples;
  let title;
  if (design) {
    samples = await samplesRepo.getByDesign(design);
    samples = samples.filter((s) => s.status === 'with_customer');
    title = `📋 *Sample Status — Design ${design}*`;
  } else {
    samples = await samplesRepo.getActive();
    if (daysBack && Number.isFinite(daysBack)) {
      const cutoff = Date.now() - daysBack * 86400000;
      samples = samples.filter((s) => {
        const t = s.date_given ? new Date(s.date_given).getTime() : NaN;
        return Number.isFinite(t) && t >= cutoff;
      });
      title = `📋 *Sample Status — Last ${daysBack} days*`;
    } else {
      title = '📋 *Sample Status — All Active*';
    }
  }
  if (!samples.length) {
    const hint = daysBack ? ` in the last ${daysBack} days` : '';
    await bot.sendMessage(chatId, `No active samples found${hint}.`,
      { reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] } });
    return;
  }
  const report = buildSampleStatusReport(samples, title);
  await sendLong(bot, chatId, report,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] } });
}

/* ─── Give Sample Button Flow ─────────────────────────────────────────────
 * Full tap-driven flow: design → shade → customer → qty → type → follow-up
 * → confirm. Uses a single evolving message that carries a breadcrumb header
 * so the user never loses context of what's been picked so far.
 *
 * Session shape: { type: 'sample_flow', step, design, shade, customer,
 *                  quantity, sample_type, followup_date, requestedBy,
 *                  flowMessageId (for in-place editing) }
 */

function _sampleHeader(session) {
  const lines = ['🧪 *Give Sample*'];
  if (session.design) lines.push(`✓ Design: *${session.design}*${session.shade ? ' Shade ' + session.shade : ''}`);
  if (session.customer) lines.push(`✓ Customer: *${session.customer}*`);
  if (session.quantity) lines.push(`✓ Qty: *${session.quantity} pcs*`);
  if (session.sample_type) lines.push(`✓ Type: *${session.sample_type}*`);
  if (session.followup_date) lines.push(`✓ Follow-up: *${fmtDate(session.followup_date) || session.followup_date}*`);
  return lines.join('\n');
}

async function _sampleRender(bot, chatId, userId, prompt, rows) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const text = _sampleHeader(session) + '\n\n' + prompt;
  const opts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };
  const mid = session.flowMessageId;
  if (mid) {
    try {
      await bot.editMessageText(text, { chat_id: chatId, message_id: mid, ...opts });
      return;
    } catch (e) {
      // MNU-1 — "message is not modified" means the screen is ALREADY correct.
      // Without this guard it fell through to sendMessage and spawned a
      // duplicate card on every such tap. The shared helpers fixed this long
      // ago (telegramUI.js:18-25); these two legacy renderers never got it.
      if (isNotModified(e)) return;
      /* deleted / photo anchor — fall through to a fresh send */
    }
  }
  const sent = await bot.sendMessage(chatId, text, opts);
  session.flowMessageId = sent.message_id;
  sessionStore.set(userId, session);
}

async function startSampleFlowButton(bot, chatId, userId, messageId = null) {
  sessionStore.set(userId, {
    type: 'sample_flow', step: 'design', requestedBy: userId,
    flowMessageId: messageId || null,
  });
  await showSampleDesignPicker(bot, chatId, userId);
}

async function showSampleDesignPicker(bot, chatId, userId, showAll = false) {
  const raw = await inventoryRepository.getDistinctDesigns();
  const designs = [...new Set(raw.map((d) => (d.design || '').trim()).filter(Boolean))].sort();
  if (!designs.length) {
    await bot.sendMessage(chatId, 'No designs found in inventory.');
    sessionStore.clear(userId);
    return;
  }
  const MAX_VISIBLE = 12;
  const visible = showAll ? designs : designs.slice(0, MAX_VISIBLE);
  const rows = [];
  for (let i = 0; i < visible.length; i += 3) {
    const row = [];
    for (let j = i; j < i + 3 && j < visible.length; j++) {
      row.push({ text: visible[j], callback_data: `smd:${visible[j].slice(0, 55)}` });
    }
    rows.push(row);
  }
  if (!showAll && designs.length > MAX_VISIBLE) {
    rows.push([{ text: `📋 See All (${designs.length})`, callback_data: 'smd:__more__' }]);
  }
  rows.push([{ text: '❌ Cancel', callback_data: 'smcanc:0' }]);
  await _sampleRender(bot, chatId, userId, 'Pick a design:', rows);
}

async function showSampleShadePicker(bot, chatId, userId, design) {
  const allInv = await inventoryRepository.getAll();
  // Group: shade → Set of distinct *available* packageNo. Available rows
  // are "currently in stock and not sold/scrapped"; this matches what the
  // sales side sees for the same shade.
  const shadeBales = new Map();
  for (const r of allInv) {
    if (r.design !== design) continue;
    if (r.status !== 'available') continue;
    const k = r.shade || '-';
    if (!shadeBales.has(k)) shadeBales.set(k, new Set());
    shadeBales.get(k).add(r.packageNo);
  }
  const shades = [...shadeBales.keys()].sort();
  if (!shades.length) {
    await bot.sendMessage(chatId, `No shades found for design ${design}.`);
    sessionStore.clear(userId);
    return;
  }

  // Catalog name lookup so we can render "<#> - <name> (<qty> bales)".
  let nameMap;
  try {
    const asset = await designAssetsRepo.findActive(design);
    nameMap = buildShadeNameMap(asset);
  } catch (_) {
    nameMap = new Map();
  }

  // Sample flow doesn't carry a productType yet — fabric defaults to "bale/bales".
  const buttons = shades.map((s) => ({
    text: buildShadeLabel(s, nameMap, shadeBales.get(s).size),
    callback_data: `smsh:${s.slice(0, 55)}`,
  }));
  const rows = layoutShadeRows(buttons);
  rows.push([
    { text: '⬅️ Back', callback_data: 'smb:design' },
    { text: '❌ Cancel', callback_data: 'smcanc:0' },
  ]);
  await _sampleRender(bot, chatId, userId, 'Pick a shade:', rows);
}

async function showSampleCustomerPicker(bot, chatId, userId, showAll = false) {
  const session = sessionStore.get(userId);
  if (!session) return;

  // CUS-3 — a sample names no store, so the picker takes the viewer's own
  // supply scope (one store → that store's customers; admins → everyone).
  const customerScope = require('../services/customerScope');
  const scopeWhs = await supplyScopeWarehouses(userId);
  const scoped = customerScope.forStore(await customersRepo.getAll(), scopeWhs.length === 1 ? scopeWhs[0] : '');
  const active = scoped.all;

  const topBuyers = await getTopBuyersForDesigns([session.design]);
  const suggestedSet = new Set(topBuyers.slice(0, 6));
  const suggested = active.filter((c) => suggestedSet.has(c.name));
  const remaining = active.filter((c) => !suggestedSet.has(c.name));

  const list = showAll ? remaining : (suggested.length ? suggested : active.slice(0, 6));
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    const icon = showAll ? '👤' : '⭐';
    const row = [{ text: customerScope.chipLabel(list[i], icon), callback_data: `smcu:${list[i].name.slice(0, 55)}` }];
    if (list[i + 1]) row.push({ text: customerScope.chipLabel(list[i + 1], icon), callback_data: `smcu:${list[i + 1].name.slice(0, 55)}` });
    rows.push(row);
  }
  if (!showAll && remaining.length) {
    rows.push([{ text: '📋 See More Customers', callback_data: 'smcu:__more__' }]);
  }
  rows.push([{ text: '➕ Add New Customer', callback_data: 'smcu:__new__' }]);
  rows.push([
    { text: '⬅️ Back', callback_data: 'smb:shade' },
    { text: '❌ Cancel', callback_data: 'smcanc:0' },
  ]);

  const prompt = showAll ? 'All other customers:' : 'Who is this sample for?\n(⭐ top buyers of this design)';
  await _sampleRender(bot, chatId, userId, prompt, rows);
}

async function showSampleQuantityPicker(bot, chatId, userId) {
  const rows = [
    [
      { text: '1 pc',  callback_data: 'smq:1' },
      { text: '2 pcs', callback_data: 'smq:2' },
      { text: '3 pcs', callback_data: 'smq:3' },
      { text: '5 pcs', callback_data: 'smq:5' },
    ],
    [{ text: '✏️ Custom', callback_data: 'smq:__custom__' }],
    [
      { text: '⬅️ Back', callback_data: 'smb:customer' },
      { text: '❌ Cancel', callback_data: 'smcanc:0' },
    ],
  ];
  await _sampleRender(bot, chatId, userId, 'How many sample pieces?', rows);
}

async function showSampleTypePicker(bot, chatId, userId) {
  const rows = [
    [
      { text: 'Type A', callback_data: 'smpt:A' },
      { text: 'Type B', callback_data: 'smpt:B' },
      { text: 'Type C', callback_data: 'smpt:C' },
    ],
    [
      { text: '⬅️ Back', callback_data: 'smb:quantity' },
      { text: '❌ Cancel', callback_data: 'smcanc:0' },
    ],
  ];
  await _sampleRender(bot, chatId, userId, 'Select sample type:', rows);
}

async function showSampleFollowupPicker(bot, chatId, userId) {
  // TIME-1 — offsets from the Lagos day, not the server clock.
  const d3 = lagosDayPlus(3);
  const d7 = lagosDayPlus(7);
  const d14 = lagosDayPlus(14);
  const rows = [
    [
      { text: `📅 ${fmtDate(d3)} (+3d)`,  callback_data: `smfq:${d3}` },
      { text: `📅 ${fmtDate(d7)} (+7d)`,  callback_data: `smfq:${d7}` },
    ],
    [
      { text: `📅 ${fmtDate(d14)} (+14d)`, callback_data: `smfq:${d14}` },
      { text: '🗓️ Pick from calendar',    callback_data: 'smfcal:0' },
    ],
    [
      { text: '⬅️ Back', callback_data: 'smb:type' },
      { text: '❌ Cancel', callback_data: 'smcanc:0' },
    ],
  ];
  await _sampleRender(bot, chatId, userId, 'When to follow up with customer?', rows);
}

async function showSampleConfirmation(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const rows = [
    [
      { text: '✅ Submit for Approval', callback_data: 'smpconf:1' },
      { text: '❌ Cancel', callback_data: 'smcanc:0' },
    ],
    [{ text: '⬅️ Back', callback_data: 'smb:followup' }],
  ];
  await _sampleRender(bot, chatId, userId, '*Confirm and submit?*', rows);
}

/* ─── Add Customer Button Flow ────────────────────────────────────────────
 * name (text) → phone (text/skip) → address (text/skip) → category (tap)
 * → credit limit (tap preset or custom) → payment terms (text)
 * → notes (text/skip) → confirm (tap) → 2-admin approval queue.
 *
 * Session shape: { type: 'add_customer_flow', step, name, phone, address,
 *                  category, credit_limit, payment_terms, notes,
 *                  flowMessageId }
 */

const CUSTOMER_CATEGORIES = ['Wholesale', 'Retail', 'Distributor', 'Wholesaler'];
const CREDIT_PRESETS = [0, 50000, 100000, 200000, 500000];

/**
 * CON-1 (owner, 15-Aug-2026) — "Keep single entry of any user added in
 * telegram. Add contact flow has perfect build in this situation. For any
 * other addition contact will have sub-categories if-needed."
 *
 * One door adds a person, and the FIRST question is what kind of person
 * they are. The kinds are contactsRepository.TYPES, so the answer is the
 * contact's own `type` — nothing new to store.
 *
 * The sub-categories (Wholesale/Retail/…, credit limit, payment terms)
 * belong to a CUSTOMER and are asked only when Customer is picked; every
 * other kind walks straight past them. Employees are NOT here: they keep
 * arriving through the Railway variables and the Add Employee door.
 */
const PERSON_TYPES = [
  { key: 'customer', label: '🛒 Customer' },
  { key: 'worker', label: '👷 Worker' },
  { key: 'agent', label: '🤝 Agent' },
  { key: 'supplier', label: '🚚 Supplier' },
  { key: 'other', label: '📎 Other' },
];

/**
 * CON-2 (owner's go, 19-Nov-2026) — ONE door for every customer entry.
 *
 * Samples, Orders and the receipt upload each carried their own "➕ New
 * customer" button with a private two-question form (name, phone) and a
 * private request (`new_customer`): a Pending row written BEFORE approval,
 * no network node, no category or terms, no triage chips. Each button is
 * now a shortcut INTO the ➕ Add Contact door with the kind already set:
 * the live flow is put on hold inside the door's session, Submit raises the
 * same `add_contact` request every other entry raises, and the flow resumes
 * when an admin approves (approvalEvents.resumeHeldFlowAfterContact).
 */
const HELD_FLOWS = {
  sample_flow: { icon: '🧪', what: 'sample request', back: 'sample' },
  order_flow: { icon: '📋', what: 'order', back: 'order' },
  receipt_flow: { icon: '🧾', what: 'receipt upload', back: 'receipt' },
  // TRF-25 (decision 1) — a transfer does not WAIT for the approval: it
  // carries on at once with the customer marked as waiting (`carriesOn`), on
  // the door's short prospect path, and returns to its own "Who is it for?".
  transfer_flow: { icon: '🚚', what: 'transfer', back: 'transfer', carriesOn: true },
};
// TRF-25 — the transfer's ➕ New customer button opens this door.
require('../flows/transferFlow').setNewCustomerDoor((bot, chatId, userId) => startAddCustomerHeld(bot, chatId, userId));

/** The customer picker of the flow a held door came from. */
async function showHeldFlowCustomerPicker(bot, chatId, userId, parent) {
  if (!parent) return;
  if (parent.type === 'sample_flow') await showSampleCustomerPicker(bot, chatId, userId);
  else if (parent.type === 'order_flow') await showOrderCustomerPicker(bot, chatId, userId);
  else if (parent.type === 'receipt_flow') await showReceiptCustomerPicker(bot, chatId, userId);
  else if (parent.type === 'transfer_flow') await require('../flows/transferFlow').resumeWhoFor(bot, chatId, userId); // TRF-25
}

/**
 * CON-2 — open the door from inside a live sample / order / receipt flow.
 * The flow's session is kept whole inside the door's (`held`), so ⬅️ Back
 * and ❌ Cancel return to the picker with nothing lost.
 * @returns {Promise<boolean>} false = no such flow is live (caller says so)
 */
async function startAddCustomerHeld(bot, chatId, userId) {
  const parent = sessionStore.get(userId);
  if (!parent || !HELD_FLOWS[parent.type]) return false;
  const settings = await settingsRepo.getAll().catch(() => ({}));
  if (Number(settings.CUSTOMER_CREATION_ENABLED ?? 1) !== 1) {
    await bot.sendMessage(chatId, '🔒 Adding customers is paused for now (list cleanup in progress). Pick an existing customer instead.');
    await showHeldFlowCustomerPicker(bot, chatId, userId, parent);
    return true;
  }
  sessionStore.set(userId, {
    type: 'add_customer_flow', step: 'name', requestedBy: userId, flowMessageId: null,
    personType: 'customer', held: { flow: parent.type, session: parent },
    // TRF-25 — a transfer needs to know WHO the customer is, not their terms:
    // the short prospect path, and the transfer's own 30-minute life.
    ...(HELD_FLOWS[parent.type].carriesOn ? { prospect: true, ttlMs: parent.ttlMs } : {}),
  });
  await showAddPersonNameStep(bot, chatId, userId);
  return true;
}

/**
 * CON-2 — leave a held door without submitting: the flow it came from is
 * live again at its customer picker.
 * @returns {Promise<boolean>} true = a held flow was restored
 */
async function returnToHeldFlow(bot, chatId, userId, doorSession) {
  const held = doorSession && doorSession.held;
  if (!held || !held.session || !HELD_FLOWS[held.flow]) return false;
  const parent = { ...held.session, step: HELD_FLOWS[held.flow].carriesOn ? 'who' : 'customer' }; // TRF-25: a transfer's own step
  delete parent.pendingCustomerName; delete parent.pendingCustomerId; delete parent.customerApprovalId;
  sessionStore.set(userId, parent);
  await showHeldFlowCustomerPicker(bot, chatId, userId, parent);
  return true;
}

/** Only a customer carries a trade category, a credit limit and terms. */
function personTypeIsCustomer(session) {
  return (session && session.personType) === 'customer';
}

const PERSON_TYPE_LABEL = (k) => (PERSON_TYPES.find((t) => t.key === k) || {}).label || k;

function _acHeader(session) {
  // CON-1 — one door, so the title names the KIND being added rather
  // than always saying "Customer".
  // PRS-1 — the short path for a buyer who has not bought yet.
  const lines = [session.prospect ? '🆕 *Add prospect*' : '➕ *Add contact*'];
  if (session.personType) lines.push(`✓ Type: *${PERSON_TYPE_LABEL(session.personType)}*${session.prospect ? ' · no sale yet' : ''}`);
  // CON-2 — raised from inside another flow: say what is waiting on it.
  const heldMeta = session.held && HELD_FLOWS[session.held.flow];
  if (heldMeta) {
    lines.push(heldMeta.carriesOn
      ? `${heldMeta.icon} Your ${heldMeta.what} continues as soon as you submit this customer.` // TRF-25
      : `${heldMeta.icon} Your ${heldMeta.what} is on hold until this customer is approved.`);
  }
  if (session.name) lines.push(`✓ Name: *${session.name}*`);
  if (session.phone) lines.push(`✓ Phone: *${session.phone}*`);
  if (session.phone === '') lines.push(`✓ Phone: _skipped_`);
  if (session.address) lines.push(`✓ Address: *${session.address}*`);
  if (session.address === '') lines.push(`✓ Address: _skipped_`);
  if (session.category) lines.push(`✓ Category: *${session.category}*`);
  if (session.credit_limit !== undefined && session.credit_limit !== null) {
    lines.push(`✓ Credit limit: *${money.sale(session.credit_limit)}*`);
  }
  if (session.payment_terms) lines.push(`✓ Payment terms: *${session.payment_terms}*`);
  if (session.notes) lines.push(`✓ Notes: *${session.notes}*`);
  if (session.notes === '') lines.push(`✓ Notes: _skipped_`);
  // PRS-1 — the business card kept as evidence with the request.
  if (session.card && session.card.fileId) lines.push('✓ Business card: *attached*');
  if (session.card === null) lines.push('✓ Business card: _none_');
  // CRM-R1 — the provisional store a prospect is tagged with.
  if (Array.isArray(session.stores) && session.stores.length) lines.push(`✓ Store: *${session.stores.join(' · ')}* _(provisional)_`);
  return lines.join('\n');
}

async function _acRender(bot, chatId, userId, prompt, rows) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const text = _acHeader(session) + '\n\n' + prompt;
  const opts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };
  const mid = session.flowMessageId;
  if (mid) {
    try {
      await bot.editMessageText(text, { chat_id: chatId, message_id: mid, ...opts });
      return;
    } catch (e) {
      // MNU-1 — same duplicate-card bug as _sampleRender: an identical edit
      // throws "message is not modified", which is success, not failure.
      if (isNotModified(e)) return;
      /* deleted / photo anchor — fall through to a fresh send */
    }
  }
  const sent = await bot.sendMessage(chatId, text, opts);
  session.flowMessageId = sent.message_id;
  sessionStore.set(userId, session);
}

async function startAddCustomerFlow(bot, chatId, userId, messageId = null) {
  sessionStore.set(userId, {
    // CON-1 — the session type keeps its name so every existing guard,
    // janitor entry and text handler keeps working; what changed is that
    // the flow now asks WHO this is before anything else.
    type: 'add_customer_flow', step: 'type', requestedBy: userId,
    flowMessageId: messageId || null,
  });
  await showAddPersonTypePicker(bot, chatId, userId);
}

/**
 * CUS-4 (owner's Go, 17-Nov-2026) — a typed customer line opens THIS door
 * already filled in, at its confirm card. Owner, on three typed lines
 * answered by the chips card: "My office employees aren't able to add
 * customer by direct typing."
 *
 * It is a shortcut INTO the one door (§12b), never a second one: the same
 * session, the same confirm card, the same Submit, the same `add_contact`
 * request and admin triage. The two protections the 29-Jul typo cleanup
 * put on customer creation still stand in front of it — the Settings
 * freeze and the name / alias collision check — and nothing is written
 * until the employee taps Submit and an admin approves.
 *
 * The kind is Customer (that is what the line is for; the admin's chips can
 * still re-route it). Category, credit limit and payment terms are left to
 * the door's defaults at submit (Retail · 0 · COD); ✏️ Change details walks
 * the full form instead.
 *
 * @param {{name:string, phone:string, address:string, otherPhones:string[], form:string}} parsed
 * @returns {Promise<boolean>} true = the message was answered here
 */
async function startAddCustomerFromLine(bot, chatId, userId, parsed) {
  const settings = await settingsRepo.getAll().catch(() => ({}));
  if (Number(settings.TYPED_CUSTOMER_LINE ?? 1) === 0) return false; // switched off: as before
  if (Number(settings.CUSTOMER_CREATION_ENABLED ?? 1) !== 1) {
    await bot.sendMessage(chatId, '🔒 Adding customers is paused for now (list cleanup in progress). Nothing was opened.');
    return true;
  }
  try {
    const free = await require('../services/customerEntity').assertNameFree(parsed.name);
    if (!free.ok) {
      const ex = free.existing || {};
      const as = ex.name && ex.name !== parsed.name ? ` as ${ex.name}` : '';
      await bot.sendMessage(chatId,
        `⚠️ ${parsed.name} is already on the customer list${as}${ex.customer_id ? ` (${ex.customer_id})` : ''}.\nNothing was opened. Pick them from the customer list instead.`);
      return true;
    }
  } catch (e) {
    logger.warn(`startAddCustomerFromLine: name check failed (allowing): ${e.message}`);
  }
  usageTracker.track({ userId, surface: 'nlp', feature: 'add_contact', event: 'nlp_intent', meta: { local: true, form: parsed.form } });
  sessionStore.set(userId, {
    type: 'add_customer_flow', step: 'notes', requestedBy: userId, flowMessageId: null,
    personType: 'customer', name: parsed.name, phone: parsed.phone,
    ...(parsed.address ? { address: parsed.address } : {}),
    // A second number on the line is kept, never dropped.
    ...(parsed.otherPhones && parsed.otherPhones.length ? { notes: `Other phone: ${parsed.otherPhones.join(', ')}` } : {}),
    fromTypedLine: true,
  });
  // The store follows the door's own rule (CRM-R1): a one-store employee's
  // store is stamped, anyone else picks or places later — then the confirm card.
  await showAddCustomerStoreStepOrConfirm(bot, chatId, userId);
  return true;
}

/**
 * PRS-1 (owner's go, 19-Nov-2026) — 🆕 Add Prospect: the SHORT path into
 * this door for a marketer or a salesperson who met a buyer.
 *
 * A shortcut INTO the one door (§12b), never a second form: the same
 * session, the same name / freeze / collision checks, the same confirm
 * card, the same `add_contact` request and admin triage. The kind is
 * already Customer; the address, category, credit limit, terms and notes
 * are not asked (the door's defaults apply at submit — Retail · 0 · COD).
 * What it adds is one step of its own: the business card, a photo kept as
 * evidence with the request.
 *
 *   name → phone → business card → store (the door's CRM-R1 rule) → confirm
 */
async function startAddProspect(bot, chatId, userId, messageId = null) {
  sessionStore.set(userId, {
    type: 'add_customer_flow', step: 'name', requestedBy: userId,
    flowMessageId: messageId || null, personType: 'customer', prospect: true,
  });
  await showAddPersonNameStep(bot, chatId, userId);
}

/** PRS-1 — the business card: a photo, or Skip when a phone number was given. */
async function showAddProspectCardStep(bot, chatId, userId, note = '') {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'card';
  sessionStore.set(userId, session);
  const hasPhone = !!String(session.phone || '').trim();
  const rows = [];
  if (hasPhone) rows.push([{ text: '⏭ Skip card', callback_data: 'acskip:card' }]);
  rows.push([
    { text: '⬅️ Back', callback_data: 'acb:phone' },
    { text: '❌ Cancel', callback_data: 'accanc:0' },
  ]);
  const ask = hasPhone
    ? '📇 Send a *photo of their business card* (or tap Skip):'
    : '📇 Send a *photo of their business card*.\n_No phone number was given, so the card is needed. Tap Back to enter the phone instead._';
  await _acRender(bot, chatId, userId, `${note ? `${note}\n\n` : ''}${ask}`, rows);
}

/**
 * PRS-1 — a photo arrived while the prospect door waits for the card.
 * @returns {Promise<boolean>} true = the message was the card
 */
async function handleAddProspectCard(bot, msg) {
  const userId = String(msg.from.id);
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'add_customer_flow' || !session.prospect || session.step !== 'card') return false;
  const card = require('../services/prospectDoor').cardFromMessage(msg);
  if (!card) {
    // A PDF or another file is not a picture of a card: say so, keep the step.
    await bot.sendMessage(msg.chat.id, session.phone
      ? '📇 The business card must be a photo. Send it as a picture, or tap ⏭ Skip card.'
      : '📇 The business card must be a photo. Send it as a picture, or tap ⬅️ Back to enter the phone number.');
    return true;
  }
  session.card = card;
  sessionStore.set(userId, session);
  await showAddCustomerStoreStepOrConfirm(bot, msg.chat.id, userId);
  return true;
}

/** CON-1 — step 1 of the one door: what kind of person is this? */
async function showAddPersonTypePicker(bot, chatId, userId) {
  const rows = [];
  for (let i = 0; i < PERSON_TYPES.length; i += 2) {
    const row = [{ text: PERSON_TYPES[i].label, callback_data: `actype:${PERSON_TYPES[i].key}` }];
    if (PERSON_TYPES[i + 1]) row.push({ text: PERSON_TYPES[i + 1].label, callback_data: `actype:${PERSON_TYPES[i + 1].key}` });
    rows.push(row);
  }
  rows.push([{ text: '❌ Cancel', callback_data: 'accanc:0' }]);
  await _acRender(bot, chatId, userId,
    '➕ *Add contact*\n\nWho are you adding?', rows);
}

/** The name prompt, worded for whichever kind was picked. */
async function showAddPersonNameStep(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const isCust = personTypeIsCustomer(session);
  // P3 — admins get a ⚡ Quick Add one-liner. Offered on the CUSTOMER
  // path only: it exists to register a buyer fast, and the other kinds
  // have too few fields for a one-liner to save anything.
  const rows = [];
  // CON-2 — raised from inside a sample / order / receipt: the kind is
  // already known, so Back leaves the door for that flow's customer picker.
  // No Quick Add here: it writes at once and would skip the approval the
  // paused flow is waiting for.
  const heldMeta = session && session.held && HELD_FLOWS[session.held.flow];
  if (heldMeta) {
    rows.push([
      { text: `⬅️ Back to ${heldMeta.back}`, callback_data: 'acb:held' },
      { text: '❌ Cancel', callback_data: 'accanc:0' },
    ]);
    await _acRender(bot, chatId, userId,
      session.prospect ? 'Enter the *name* of the shop or the person (reply in chat):' : 'Enter the *full name* (reply in chat):', rows);
    return;
  }
  // PRS-1 — the kind is already set, so there is no kind step to go back to;
  // no Quick Add either (it writes at once, and a prospect is approved).
  if (session && session.prospect) {
    rows.push([{ text: '❌ Cancel', callback_data: 'accanc:0' }]);
    await _acRender(bot, chatId, userId, 'Enter the *name* of the shop or the person (reply in chat):', rows);
    return;
  }
  // ACA-1 — Quick Add writes at once on one admin's word, so it is offered
  // only while the owner's switch says one admin is enough for a customer.
  const quickOk = isCust && config.access.adminIds.includes(userId)
    && (await require('../services/customerApprovals').count()) < 2;
  if (quickOk) {
    rows.push([{ text: '⚡ Quick Add (name+phone in one line)', callback_data: 'acquick:1' }]);
  }
  rows.push([
    { text: '⬅️ Back', callback_data: 'acb:type' },
    { text: '❌ Cancel', callback_data: 'accanc:0' },
  ]);
  await _acRender(bot, chatId, userId,
    `Enter the *full name* (reply in chat)${quickOk ? ', or tap Quick Add for a one-liner' : ''}:`,
    rows);
}

/**
 * CON-1 — the one place that decides what follows the address.
 *
 * A customer goes on to its sub-categories; every other kind skips
 * straight to notes. Routing lived inline in three separate handlers
 * (typed address, skipped address, Back), so a single router is what
 * stops them drifting apart the next time a step moves.
 */
async function showAddPersonAfterAddress(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  if (personTypeIsCustomer(session)) {
    session.step = 'category';
    sessionStore.set(userId, session);
    await showAddCustomerCategoryPicker(bot, chatId, userId);
    return;
  }
  session.step = 'notes';
  sessionStore.set(userId, session);
  await showAddCustomerNotesStep(bot, chatId, userId);
}

/**
 * ACA-1 — what Quick Add answers while a new customer needs two admins, or
 * while the switch could not be read yet (then it says so, not "two admins").
 */
function quickAddClosed() {
  return require('../services/customerApprovals').confirmed()
    ? '🔏 A new customer needs two admins now, so Quick Add is closed.\n'
      + 'Type the name to use the full form — it goes to another admin for approval.'
    : '⚠️ The Settings sheet could not be read just now, so Quick Add is closed until it can be.\n'
      + 'Type the name to use the full form.';
}

/**
 * P3 — admin Quick Add path. Switches the active add_customer session into
 * 'quick_add' mode and prompts for "Name, Phone, [Address]" in one line.
 * Direct write (no approval queue) because the path is admin-only.
 */
async function startAddCustomerQuickAdd(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'add_customer_flow') return;
  if (!config.access.adminIds.includes(userId)) return;
  // ACA-1 — closed while two admins stand behind a new customer.
  if ((await require('../services/customerApprovals').count()) >= 2) {
    await bot.sendMessage(chatId, quickAddClosed());
    return;
  }
  session.step = 'quick_add';
  sessionStore.set(userId, session);
  await _acRender(bot, chatId, userId,
    'Type *Name, Phone* (comma-separated) in one line:\n_Examples:_\n  `Mariam Salisu, +234-803-555-7777`\n  `Ibrahim Yusuf` _(phone optional)_\n  `Wang Tex, +234-1-555-1234, Lagos` _(name, phone, address)_',
    [[{ text: '⬅️ Back to full form', callback_data: 'acb:name' }], [{ text: '❌ Cancel', callback_data: 'accanc:0' }]],
  );
}

const { parseQuickAddCustomerLine } = require('../utils/quickAddParser');

async function showAddCustomerPhoneStep(bot, chatId, userId) {
  const rows = [
    [{ text: '⏭ Skip phone', callback_data: 'acskip:phone' }],
    [
      { text: '⬅️ Back', callback_data: 'acb:name' },
      { text: '❌ Cancel', callback_data: 'accanc:0' },
    ],
  ];
  await _acRender(bot, chatId, userId, 'Enter *phone number* (or tap Skip):', rows);
}

async function showAddCustomerAddressStep(bot, chatId, userId) {
  const rows = [
    [{ text: '⏭ Skip address', callback_data: 'acskip:address' }],
    [
      { text: '⬅️ Back', callback_data: 'acb:phone' },
      { text: '❌ Cancel', callback_data: 'accanc:0' },
    ],
  ];
  await _acRender(bot, chatId, userId, 'Enter *address* (or tap Skip):', rows);
}

async function showAddCustomerCategoryPicker(bot, chatId, userId) {
  const rows = [];
  for (let i = 0; i < CUSTOMER_CATEGORIES.length; i += 2) {
    const row = [{ text: `🏷 ${CUSTOMER_CATEGORIES[i]}`, callback_data: `accat:${CUSTOMER_CATEGORIES[i]}` }];
    if (CUSTOMER_CATEGORIES[i + 1]) row.push({ text: `🏷 ${CUSTOMER_CATEGORIES[i + 1]}`, callback_data: `accat:${CUSTOMER_CATEGORIES[i + 1]}` });
    rows.push(row);
  }
  rows.push([
    { text: '⬅️ Back', callback_data: 'acb:address' },
    { text: '❌ Cancel', callback_data: 'accanc:0' },
  ]);
  await _acRender(bot, chatId, userId, 'Pick *category*:', rows);
}

async function showAddCustomerCreditPicker(bot, chatId, userId) {
  const rows = [];
  // 3-per-row grid: 0 / 50k / 100k, 200k / 500k / Custom
  const cells = [
    ...CREDIT_PRESETS.map((v) => ({ text: v === 0 ? '0' : `${(v / 1000).toFixed(0)}k`, callback_data: `accred:${v}` })),
    { text: '✏️ Custom', callback_data: 'accred:__custom__' },
  ];
  for (let i = 0; i < cells.length; i += 3) {
    rows.push(cells.slice(i, i + 3));
  }
  rows.push([
    { text: '⬅️ Back', callback_data: 'acb:category' },
    { text: '❌ Cancel', callback_data: 'accanc:0' },
  ]);
  await _acRender(bot, chatId, userId, 'Pick *credit limit*:', rows);
}

async function showAddCustomerPaymentTermsStep(bot, chatId, userId) {
  // Payment terms stays as free-text (Q3 answer). Offer common hint + cancel.
  const rows = [
    [
      { text: 'COD',    callback_data: 'acpt:COD' },
      { text: 'Net 7',  callback_data: 'acpt:Net 7' },
      { text: 'Net 14', callback_data: 'acpt:Net 14' },
    ],
    [
      { text: 'Net 30', callback_data: 'acpt:Net 30' },
      { text: 'Credit', callback_data: 'acpt:Credit' },
      { text: '✏️ Custom', callback_data: 'acpt:__custom__' },
    ],
    [
      { text: '⬅️ Back', callback_data: 'acb:credit' },
      { text: '❌ Cancel', callback_data: 'accanc:0' },
    ],
  ];
  await _acRender(bot, chatId, userId, 'Pick *payment terms*:', rows);
}

async function showAddCustomerNotesStep(bot, chatId, userId) {
  // Back returns to the step this kind came from: only a customer has
  // payment terms; every other kind reached the notes from the address.
  const backTo = personTypeIsCustomer(sessionStore.get(userId)) ? 'acb:terms' : 'acb:address';
  const rows = [
    [{ text: '⏭ Skip notes', callback_data: 'acskip:notes' }],
    [
      { text: '⬅️ Back', callback_data: backTo },
      { text: '❌ Cancel', callback_data: 'accanc:0' },
    ],
  ];
  await _acRender(bot, chatId, userId, 'Add any *notes* (or tap Skip):', rows);
}

/**
 * CRM-R1 — after the notes: a CUSTOMER gets a store. An employee with ONE
 * store on their Users row is not asked (stamped silently); several stores,
 * or an admin, pick from chips or place later. Other kinds skip straight on.
 */
async function showAddCustomerStoreStepOrConfirm(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const goConfirm = async () => { session.step = 'confirm'; sessionStore.set(userId, session); await showAddCustomerConfirmation(bot, chatId, userId); };
  if (!personTypeIsCustomer(session) || Array.isArray(session.stores)) { await goConfirm(); return; }
  let mine = [];
  let held = 0;
  if (!config.access.adminIds.includes(userId)) {
    try { const u = await usersRepository.findByUserId(userId); mine = (u && Array.isArray(u.warehouses)) ? u.warehouses.filter(Boolean) : []; } catch (_) { mine = []; }
    held = mine.length;
    mine = await require('../services/warehouseRegistry').pickable(mine); // WH-R1 — a removed store is never stamped
  }
  if (mine.length === 1) { session.stores = [mine[0]]; await goConfirm(); return; }
  // WH-R1 — every store of theirs was removed: placed later, never the whole company.
  if (held && !mine.length) { session.stores = []; await goConfirm(); return; }
  const places = mine.length ? mine : await _cdPlaces();
  if (!places.length) { session.stores = []; await goConfirm(); return; }
  session.step = 'store';
  session._storeChoices = places;
  sessionStore.set(userId, session);
  const rows = [];
  for (let i = 0; i < places.length; i += 2) {
    const row = [{ text: `🏙 ${places[i]}`, callback_data: `acst:${i}` }];
    if (places[i + 1]) row.push({ text: `🏙 ${places[i + 1]}`, callback_data: `acst:${i + 1}` });
    rows.push(row);
  }
  rows.push([{ text: '❔ Place later', callback_data: 'acst:__later__' }]);
  // PRS-1 — a prospect reached the store from the business card, not the notes.
  rows.push([{ text: '⬅️ Back', callback_data: session.prospect ? 'acb:card' : 'acb:notes' }, { text: '❌ Cancel', callback_data: 'accanc:0' }]);
  await _acRender(bot, chatId, userId, 'Which store does this customer belong to? _(provisional until their first sale)_', rows);
}
async function showAddCustomerConfirmation(bot, chatId, userId) {
  // CUS-4 — a card filled from a typed line never walked the form, so its
  // way back is the whole form from the name, not the notes step.
  const live = sessionStore.get(userId) || {};
  const typedLine = !!live.fromTypedLine;
  // PRS-1 — a prospect's way back is its own last step, the business card.
  const backRow = live.prospect
    ? { text: '⬅️ Back', callback_data: 'acb:card' }
    : (typedLine ? { text: '✏️ Change details', callback_data: 'acb:name' } : { text: '⬅️ Back', callback_data: 'acb:notes' });
  const rows = [
    [
      { text: '✅ Submit for Approval', callback_data: 'acconf:1' },
      { text: '❌ Cancel', callback_data: 'accanc:0' },
    ],
    [backRow],
  ];
  await _acRender(bot, chatId, userId, '*Confirm and submit for admin approval?*', rows);
}

/* ─── Bank Manager (admin-only, tap-based) ────────────────────────────────
 * Shows current banks as tappable buttons; taps trigger a remove-confirm.
 * An "➕ Add New Bank" button asks for a bank name (free-text, only this
 * one text input in the flow). All mutations go through 2-admin approval.
 */

async function showBankManager(bot, chatId, userId, messageId = null) {
  const all = await settingsRepo.getAll();
  const banks = (all.BANK_LIST || '').split(',').map((b) => b.trim()).filter(Boolean);

  const rows = [];
  if (banks.length) {
    for (let i = 0; i < banks.length; i += 2) {
      const row = [{ text: `🏦 ${banks[i]}  ✕`, callback_data: `bkrm:${banks[i].slice(0, 50)}` }];
      if (banks[i + 1]) row.push({ text: `🏦 ${banks[i + 1]}  ✕`, callback_data: `bkrm:${banks[i + 1].slice(0, 50)}` });
      rows.push(row);
    }
  }
  rows.push([{ text: '➕ Add New Bank', callback_data: 'bkadd:0' }]);
  rows.push([{ text: '⬅ Back', callback_data: 'act:__back__' }]);

  const text = `🏦 *Bank Manager*\n\nRegistered banks: ${banks.length}\n_Tap a bank to remove it. Changes go to 2-admin approval._`;
  await editOrSend(bot, chatId, messageId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

async function showBankRemoveConfirm(bot, chatId, bankName, messageId = null) {
  const rows = [[
    { text: '✅ Confirm Remove', callback_data: `bkrmc:${bankName.slice(0, 50)}` },
    { text: '❌ Cancel',         callback_data: 'bkback:0' },
  ]];
  const text = `🏦 *Remove Bank*\n\nBank: *${bankName}*\n\n_This will queue a 2-admin approval to remove it from the payment options._`;
  await editOrSend(bot, chatId, messageId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

/* ─── Update Price tap flow ──────────────────────────────────────────────
 * Design pick → Shade pick (or All) → nudge presets → confirm → queue approval.
 * Session: { type: 'update_price_flow', design, shade, currentPrice, newPrice, flowMessageId }
 */
async function startUpdatePriceFlow(bot, chatId, userId, messageId = null, page = 0) {
  const designs = await inventoryRepository.getDistinctDesigns();
  const uniqDesigns = [...new Set(designs.map((d) => String(d.design || '').trim()).filter(Boolean))].sort();
  if (!uniqDesigns.length) {
    await editOrSend(bot, chatId, messageId, 'No designs in inventory.', {});
    return;
  }
  // PGN-1 — 45 a page (15 rows of 3, the old cap), never silently cut.
  const pg = listPager.paginate(uniqDesigns, page, 45);
  sessionStore.set(userId, { type: 'update_price_flow', step: 'design', flowMessageId: messageId || null, page: pg.page });
  const rows = [];
  for (let i = 0; i < pg.items.length; i += 3) {
    rows.push(pg.items.slice(i, i + 3).map((d) => ({ text: d, callback_data: `upd:${d.slice(0, 50)}` })));
  }
  const nav = listPager.navRow(pg, (n) => `uppg:${n}`);
  if (nav.length) rows.push(nav);
  rows.push([{ text: '❌ Cancel', callback_data: 'upcanc:0' }]);
  await editOrSend(bot, chatId, messageId,
    `💲 *Update Price*\n\nSelect the design:${listPager.pageSuffix(pg, '\n\n')}`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showUpdatePriceShadePicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const all = await inventoryRepository.getAll();
  // Group: shade → Set of distinct *available* packageNo for this design.
  const designUC = String(session.design).toUpperCase();
  const shadeBales = new Map();
  for (const r of all) {
    if (String(r.design || '').trim().toUpperCase() !== designUC) continue;
    const k = String(r.shade || '').trim();
    if (!k) continue;
    if (!shadeBales.has(k)) shadeBales.set(k, new Set());
    if (r.status === 'available') shadeBales.get(k).add(r.packageNo);
  }
  const shades = [...shadeBales.keys()].sort();

  // Catalog name lookup for "<#> - <name>" display.
  let nameMap;
  try {
    const asset = await designAssetsRepo.findActive(session.design);
    nameMap = buildShadeNameMap(asset);
  } catch (_) {
    nameMap = new Map();
  }

  const shadeButtons = shades.map((s) => ({
    text: buildShadeLabel(s, nameMap, shadeBales.get(s).size),
    callback_data: `ups:${s.slice(0, 50)}`,
  }));

  const rows = [[{ text: '🎨 All shades', callback_data: 'ups:__all__' }]];
  for (const r of layoutShadeRows(shadeButtons)) rows.push(r);
  if (rows.length > 15) rows.splice(15);
  rows.push([
    { text: '⬅️ Back', callback_data: 'upb:design' },
    { text: '❌ Cancel', callback_data: 'upcanc:0' },
  ]);

  // PRICE-VIS-C1 — non-blocking sample-photo warning. Flag was set on the
  // `upd:` callback when maybeSendDesignPreview reported no active asset.
  const warnLine = session.sampleOnFile === false
    ? `\n⚠️ *No sample photo on file for ${session.design}* — upload via Design Photos so you can visually distinguish batches. You can still proceed.\n`
    : '';
  const text = `💲 *Update Price*\n\n✓ Design: *${session.design}*${warnLine}\n\nSelect shade:`;
  await editOrSend(bot, chatId, session.flowMessageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showUpdatePriceNudgePicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  // Find current price (most recent) for the filter.
  const all = await inventoryRepository.getAll();
  const matches = all.filter((r) => {
    if (String(r.design || '').trim().toUpperCase() !== String(session.design).toUpperCase()) return false;
    if (session.shade !== '__all__' && String(r.shade || '').trim().toUpperCase() !== String(session.shade).toUpperCase()) return false;
    return true;
  });
  const prices = matches.map((r) => Number(r.pricePerYard)).filter((n) => Number.isFinite(n) && n > 0);
  const currentPrice = prices.length ? prices[prices.length - 1] : 0;
  session.currentPrice = currentPrice;
  sessionStore.set(userId, session);

  const base = currentPrice || 1000;
  const mk = (d) => ({ text: `${d >= 0 ? '+' : ''}${d}`, callback_data: `upn:${base + d}` });
  const rows = [
    [mk(-20), mk(-10), mk(-5), mk(5), mk(10), mk(20)],
    [{ text: '✏️ Custom price', callback_data: 'upn:__custom__' }],
    [
      { text: '⬅️ Back', callback_data: 'upb:shade' },
      { text: '❌ Cancel', callback_data: 'upcanc:0' },
    ],
  ];
  const shadeLabel = session.shade === '__all__' ? 'All shades' : session.shade;
  const text = `💲 *Update Price*\n\n✓ Design: *${session.design}*\n✓ Shade: *${shadeLabel}*\n` +
               `💰 Current price: *${currentPrice ? money.saleRate(currentPrice) : '—/yd'}*\n\nPick a nudge or enter custom:`;
  await editOrSend(bot, chatId, session.flowMessageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showUpdatePriceConfirm(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const shadeLabel = session.shade === '__all__' ? 'All shades' : session.shade;

  // PRICE-VIS-C1 — context lines so the admin knows exactly which batch
  // they're pricing. Sample status reflects whether DesignAssets has an
  // active card; latest stock month/year is the most recent dateReceived
  // among matching inventory rows.
  const sampleLine = session.sampleOnFile === false
    ? '📷 Sample: ⚠️ no photo on file'
    : '📷 Sample: ✓ on file';

  let stockLine = '';
  try {
    const all = await inventoryRepository.getAll();
    const designUC = String(session.design).toUpperCase();
    const matchDates = all
      .filter((r) => String(r.design || '').trim().toUpperCase() === designUC)
      .filter((r) => session.shade === '__all__'
        || String(r.shade || '').trim().toUpperCase() === String(session.shade).toUpperCase())
      .map((r) => String(r.dateReceived || '').trim())
      .filter(Boolean);
    if (matchDates.length) {
      matchDates.sort();
      const latest = matchDates[matchDates.length - 1];
      // Expect YYYY-MM-DD; otherwise display as-is.
      const m = /^(\d{4})-(\d{2})/.exec(latest);
      if (m) {
        const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        stockLine = `📅 Stock received: *${MONTHS[parseInt(m[2], 10) - 1] || m[2]} ${m[1]}*\n`;
      } else {
        stockLine = `📅 Stock received: *${latest}*\n`;
      }
    } else {
      stockLine = `📅 Stock received: *(no dates on file)*\n`;
    }
  } catch (_) { /* non-fatal: confirm without the date line */ }

  const text = `💲 *Confirm Price Update*\n\nDesign: *${session.design}*\nShade: *${shadeLabel}*\n` +
               `${sampleLine}\n${stockLine}` +
               `Before: *${session.currentPrice ? money.saleRate(session.currentPrice) : '—/yd'}*\n` +
               `After:  *${money.saleRate(session.newPrice)}*\n\n_Will be queued for 2-admin approval._`;
  await editOrSend(bot, chatId, session.flowMessageId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [
        { text: '✅ Submit for Approval', callback_data: 'upconf:1' },
        { text: '❌ Cancel', callback_data: 'upcanc:0' },
      ],
      [{ text: '⬅️ Back', callback_data: 'upb:nudge' }],
    ] },
  });
}

/* ─── Return Than tap flow ──────────────────────────────────────────────
 * List packages that have at least one SOLD than; pick Bale → pick sold
 * than → confirm → queue approval (mark than available again).
 */
async function startReturnThanFlow(bot, chatId, userId, messageId = null) {
  const all = await inventoryRepository.getAll();
  // TRF-INT4 — one chip per PHYSICAL bale (warehouse + printed number), so a
  // number sold in two warehouses can never collapse into one ambiguous pick.
  const byPkg = new Map();
  all.forEach((r) => {
    if (r.status !== 'sold') return;
    const pkg = String(r.packageNo || '').trim();
    if (!pkg) return;
    const wh = String(r.warehouse || '').trim();
    const key = `${wh.toUpperCase()}|${pkg}`;
    if (!byPkg.has(key)) byPkg.set(key, { pkg, warehouse: wh, design: r.design, shade: r.shade, count: 0 });
    byPkg.get(key).count += 1;
  });
  const pkgs = [...byPkg.values()].sort((a, b) => String(a.pkg).localeCompare(String(b.pkg)) || String(a.warehouse).localeCompare(String(b.warehouse)));
  if (!pkgs.length) {
    await editOrSend(bot, chatId, messageId, 'No sold thans to return.', {});
    return;
  }
  const shown = pkgs.slice(0, 30);
  // Chips are indexes into the session list (rtp:<i>) — warehouse names would
  // blow Telegram's 64-byte callback_data cap if sent inline.
  sessionStore.set(userId, {
    type: 'return_than_flow', step: 'package', flowMessageId: messageId || null,
    _pkgOptions: shown.map((p) => ({ pkg: p.pkg, warehouse: p.warehouse })),
  });
  const rows = [];
  shown.forEach((p, i) => {
    // Warehouse right after the number: Telegram truncates long labels at
    // the tail, and the warehouse is the ONLY differing token when the same
    // printed number was sold in two places.
    rows.push([{ text: `📦 ${p.pkg} · 🏭 ${p.warehouse || '—'} · ${p.design}${p.shade ? ' ' + p.shade : ''} (${p.count} sold)`, callback_data: `rtp:${i}` }]);
  });
  rows.push([{ text: '❌ Cancel', callback_data: 'rtcanc:0' }]);
  await editOrSend(bot, chatId, messageId,
    '↩️ *Return Than*\n\nSelect the Bale containing the than to return:',
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showReturnThanThanPicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  // TRF-INT4 — scoped to the picked warehouse so a same-numbered bale
  // elsewhere cannot leak its thans into this picker.
  const info = await inventoryService.getPackageSummary(session.packageNo, { warehouse: session.warehouse });
  session.design = info?.design || '';
  session.shade = info?.shade || '';
  sessionStore.set(userId, session);
  const soldThans = (info?.thans || []).filter((t) => t.status === 'sold');
  if (!soldThans.length) {
    await editOrSend(bot, chatId, session.flowMessageId, 'No sold thans in this Bale.', {});
    return;
  }
  const rows = [];
  for (let i = 0; i < soldThans.length; i += 2) {
    const mk = (t) => ({ text: `#${t.thanNo} · ${fmtQty(t.yards)}y · ${t.soldTo || '—'}`, callback_data: `rth:${t.thanNo}` });
    const row = [mk(soldThans[i])];
    if (soldThans[i + 1]) row.push(mk(soldThans[i + 1]));
    rows.push(row);
  }
  rows.push([
    { text: '⬅️ Back', callback_data: 'rtb:package' },
    { text: '❌ Cancel', callback_data: 'rtcanc:0' },
  ]);
  const text = `↩️ *Return Than*\n\n✓ Bale: *${session.packageNo}* (${session.design}${session.shade ? ' ' + session.shade : ''})${session.warehouse ? `\n🏭 Warehouse: *${session.warehouse}*` : ''}\n\nSelect the sold than to return:`;
  await editOrSend(bot, chatId, session.flowMessageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showReturnThanConfirm(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  // RET-1 — the confirm card names the buyer whose account the return
  // will credit, so a wrong pick is caught here, not at admin approval.
  let rtSoldTo = '';
  try {
    const t = await inventoryRepository.findThan(session.packageNo, session.thanNo, { warehouse: session.warehouse });
    rtSoldTo = (t && t.soldTo) || '';
  } catch (_) { /* card still renders without the buyer line */ }
  const { mdEscape: rtEsc } = require('../utils/flowKit');
  const text = `↩️ *Confirm Return Than*\n\nBale: *${session.packageNo}*\nThan: *#${session.thanNo}*\nDesign: ${session.design}${session.shade ? ' ' + session.shade : ''}${session.warehouse ? `\n🏭 Warehouse: *${session.warehouse}*` : ''}\n👤 Sold to: *${rtEsc(rtSoldTo || '(no customer recorded)')}* — the return credits this account\n\n_Will mark the than available again. Queues 2-admin approval._`;
  await editOrSend(bot, chatId, session.flowMessageId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [
        { text: '✅ Submit for Approval', callback_data: 'rtconf:1' },
        { text: '❌ Cancel', callback_data: 'rtcanc:0' },
      ],
      [{ text: '⬅️ Back', callback_data: 'rtb:than' }],
    ] },
  });
}

/* RET-1's typed-return preview (`startTypedReturnPreview`, `rtx:*`) was retired
 * 20-Oct-2026 by RET-5: every typed return line now opens the multi-bale
 * review card (returnBundleFlow, `rb:`), which carries the date, condition
 * and photo the old request never had.
 */
/** Date-range picker shown when user taps the Sample Status button. */
async function showSampleStatusDatePicker(bot, chatId, messageId = null) {
  const text = '🧪 *Sample Status*\n\nPick a time window:';
  const markup = {
    inline_keyboard: [
      [
        { text: '📅 Last 7 days',  callback_data: 'smsd:7' },
        { text: '📅 Last 30 days', callback_data: 'smsd:30' },
      ],
      [
        { text: '📅 Last 90 days', callback_data: 'smsd:90' },
        { text: '📋 All active',   callback_data: 'smsd:all' },
      ],
      [{ text: '⬅ Back to menu', callback_data: 'act:__back__' }],
    ],
  };
  const opts = { parse_mode: 'Markdown', reply_markup: markup };
  if (messageId) {
    await bot.editMessageText(text, { chat_id: chatId, message_id: messageId, ...opts }).catch(async () => {
      await bot.sendMessage(chatId, text, opts);
    });
  } else {
    await bot.sendMessage(chatId, text, opts);
  }
}

/* ─── Customer Picker for Report Buttons ──────────────────────────────────
 * Shared picker used by button-triggered reports (history / pattern / notes).
 * Emits callback_data `rpt:<reportType>:<customerName>` on selection and
 * `rpt:<reportType>:__more__` to expand the full list.
 *
 * We send customer names directly in callback_data (same pattern as
 * showSupplyCustomerPicker). Telegram's 64-byte limit on callback_data
 * means a long name would make the WHOLE keyboard send fail, so names are
 * truncated to CB_NAME_MAX on the way out and resolved back to the full
 * sheet name on the way in (cbCustomerName).
 */
/** Safe payload budget for a customer name inside callback_data. */
const CB_NAME_MAX = 40;

/**
 * Resolve a (possibly truncated) customer name from callback_data back to
 * the full name as stored in the Customers sheet, so downstream report
 * lookups still match. Falls back to the payload when nothing matches.
 * @param {string} payload name as it came off the callback
 * @returns {Promise<string>}
 */
async function cbCustomerName(payload) {
  const raw = String(payload || '');
  if (raw.length < CB_NAME_MAX) return raw; // never truncated
  try {
    const all = await customersRepo.getAll();
    const exact = all.find((c) => c.name === raw);
    if (exact) return exact.name;
    const pref = all.find((c) => String(c.name || '').startsWith(raw));
    return pref ? pref.name : raw;
  } catch (_) { return raw; }
}
const REPORT_PICKER_PROMPTS = {
  history:   { icon: '📋', label: 'Customer History', prompt: 'Pick a customer to see their timeline:' },
  pattern:   { icon: '🔍', label: 'Customer Pattern', prompt: 'Pick a customer to see their buying pattern:' },
  notes:     { icon: '📝', label: 'Customer Notes',   prompt: 'Pick a customer to see their notes:' },
  writenote: { icon: '✏️', label: 'Add Note',         prompt: 'Pick a customer to add a note for:' },
};

/** Entry point for the Add Note activity (tap-driven). */
async function startAddNoteFlow(bot, chatId, userId, messageId = null) {
  await showCustomerPickerForReport(bot, chatId, 'writenote', false, messageId);
}

async function showCustomerPickerForReport(bot, chatId, reportType, showAll = false, messageId = null) {
  const meta = REPORT_PICKER_PROMPTS[reportType];
  if (!meta) return;

  const allCust = await customersRepo.getAll();
  const active = allCust
    .filter((c) => (c.status || 'Active').toLowerCase() === 'active' && c.name)
    .sort((a, b) => a.name.localeCompare(b.name));

  if (!active.length) {
    const emptyOpts = { reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] } };
    if (messageId) {
      await bot.editMessageText('No active customers found.', { chat_id: chatId, message_id: messageId, ...emptyOpts }).catch(() => {});
    } else {
      await bot.sendMessage(chatId, 'No active customers found.', emptyOpts);
    }
    return;
  }

  const MAX_VISIBLE = 8;
  const visible = showAll ? active : active.slice(0, MAX_VISIBLE);
  const rows = [];
  for (let i = 0; i < visible.length; i += 2) {
    const row = [{ text: `👤 ${visible[i].name}`, callback_data: `rpt:${reportType}:${visible[i].name.slice(0, CB_NAME_MAX)}` }];
    if (visible[i + 1]) {
      row.push({ text: `👤 ${visible[i + 1].name}`, callback_data: `rpt:${reportType}:${visible[i + 1].name.slice(0, CB_NAME_MAX)}` });
    }
    rows.push(row);
  }
  if (!showAll && active.length > MAX_VISIBLE) {
    rows.push([{ text: `📋 See All (${active.length})`, callback_data: `rpt:${reportType}:__more__` }]);
  }
  rows.push(menuNav.backToMenuRow());

  const text = `${meta.icon} *${meta.label}*\n\n${meta.prompt}`;
  const opts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };

  if (messageId) {
    await bot.editMessageText(text, { chat_id: chatId, message_id: messageId, ...opts }).catch(async () => {
      await bot.sendMessage(chatId, text, opts);
    });
  } else {
    await bot.sendMessage(chatId, text, opts);
  }
}

/* ─── Unified Customer Details card (M3 consolidation) ────────────────────
 * One menu entry, one customer pick, then a card that swaps tabs in place
 * (History / Pattern / Notes / Add Note) — plus a global Ranking jump for
 * admins. Replaces four separate hub entries that each forced a fresh
 * pick-customer round trip.
 *
 * Callback shape (cd: prefix, 64-byte budget):
 *   cd:pk             → re-show picker (top-8)
 *   cd:pk:all         → re-show picker (full list)
 *   cd:rk             → admin: global ranking, page 0
 *   cd:rk:<page>      → admin: ranking pagination
 *   cd:c:<name>       → open card for customer; default tab = history
 *   cd:t:h:<name>     → switch to History tab
 *   cd:t:p:<name>     → switch to Pattern tab
 *   cd:t:n:<name>     → switch to Notes tab
 *   cd:t:a:<name>     → "Add Note" tab → routes to existing add_note_flow
 */

/** Inline-keyboard row(s) shown under every section of the customer card. */
function _cdTabFooter(customerName, opts = {}) {
  const safe = customerName.slice(0, CB_NAME_MAX);
  return [
    ...(opts.changeStore ? [[{ text: '🏙 Change store', callback_data: `cd:cs:${safe}` }]] : []),
    // PRS-1 — the business card kept with the request that added them.
    ...(opts.businessCard ? [[{ text: '📇 Business card', callback_data: `cd:bc:${safe}` }]] : []),
    // TAG-1 — the customer's approved places (shopPlacesFlow checks who may open the map).
    ...(opts.placesOf ? [[{ text: '🗺 Places on map', callback_data: `tgs:pc:${opts.placesOf}:x` }]] : []),
    [
      { text: '📋 History',  callback_data: `cd:t:h:${safe}` },
      { text: '🔍 Pattern',  callback_data: `cd:t:p:${safe}` },
    ],
    [
      { text: '📝 Notes',    callback_data: `cd:t:n:${safe}` },
      { text: '✏️ Add Note', callback_data: `cd:t:a:${safe}` },
    ],
    [
      { text: '👤 Pick another', callback_data: 'cd:pk' },
      { text: '⬅ Back to menu',  callback_data: 'act:__back__' },
    ],
  ];
}

/* ─── CRM-R1 (owner, 29/30-Oct-2026): customers by region ─────────────────
 * "a separate selection of chips from different regions … Lagos (Lagos +
 * Idumota) … Kano office"; "employees who belong to a certain region shall
 * not be seen from another region, only admin can see all of them at once";
 * "Instead of 'See all,' … a Next button and a Back button."
 *
 * A customer belongs to the region of their stores (Customers col N, CUS-3)
 * via the Locations register (LOC-1) — computed every time a screen opens.
 * Admin: region screen → paged list. Employee: straight into their own
 * region (the stores on their Users row); a region outside it is refused.
 *
 *   cd:rg:<key>          a list: a region name · __p__ prospects ·
 *                        __u__ not placed (admin) · __all__ everyone (admin)
 *   cd:pg:<key>:<n>      page n of that list
 *   cd:pk                back to where the viewer was (the page they left)
 *   cd:pk:home           the region screen (or the employee's own list)
 *   cd:cs:<name>         🏙 Change store on a prospect's card → store chips
 *   cd:css:<i>:<name>    pick store i → rewrites col N alone
 */
async function showCustomerDetailsPicker(bot, chatId, userId, messageId = null) {
  const region = require('../services/customerRegion');
  const map = await region.regionMap();
  const scope = await region.viewerRegions(userId, map.placeRegion);
  if (scope === null) { await _cdRegionScreen(bot, chatId, userId, messageId, map, null); return; }
  if (scope.length === 1) { await _cdList(bot, chatId, userId, messageId, scope[0], 0, map, scope); return; }
  if (!scope.length) { await _cdList(bot, chatId, userId, messageId, '__p__', 0, map, scope); return; }
  await _cdRegionScreen(bot, chatId, userId, messageId, map, scope);
}
async function _cdSend(bot, chatId, messageId, text, rows) {
  const opts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };
  if (messageId) await editOrSend(bot, chatId, messageId, text, opts);
  else await bot.sendMessage(chatId, text, opts);
}
/** The region screen: one chip per region (largest first), then the buckets. */
async function _cdRegionScreen(bot, chatId, userId, messageId, map, scope) {
  const region = require('../services/customerRegion');
  const k = region.classify(await customersRepo.getAll(), map);
  const rows = [];
  if (config.access.adminIds.includes(userId)) rows.push([{ text: '🏆 Customer Ranking (global)', callback_data: 'cd:rk' }]);
  const regions = scope ? k.regions.filter((r) => scope.includes(r.name)) : k.regions;
  for (let i = 0; i < regions.length; i += 2) {
    const chip = (r) => ({ text: `🏙 ${r.name} · ${r.count}`, callback_data: `cd:rg:${r.name.slice(0, CB_NAME_MAX)}` });
    const row = [chip(regions[i])];
    if (regions[i + 1]) row.push(chip(regions[i + 1]));
    rows.push(row);
  }
  if (scope === null) {
    const extra = [{ text: `🆕 Prospects · ${k.prospects.length}`, callback_data: 'cd:rg:__p__' }];
    if (k.notPlaced.length) extra.push({ text: `❔ Not placed yet · ${k.notPlaced.length}`, callback_data: 'cd:rg:__u__' });
    rows.push(extra);
    rows.push([{ text: `🌐 All customers · ${k.all.length}`, callback_data: 'cd:rg:__all__' }]);
  } else {
    const mine = k.prospects.filter((c) => [...region.regionsOfStores(c.stores, map.placeRegion)].some((r) => scope.includes(r)));
    rows.push([{ text: `🆕 Prospects · ${mine.length}`, callback_data: 'cd:rg:__p__' }]);
  }
  rows.push([{ text: '⬅ Back to menu', callback_data: 'act:__back__' }]);
  const text = regions.length
    ? '👤 *Customer Details*\n\nPick a region, then a customer.'
    : '👤 *Customer Details*\n\n_No region is registered yet — seed the Locations sheet (Lagos, IDUMOTA, Kano office)._';
  await _cdSend(bot, chatId, messageId, text, rows);
}
/** One paged list: a region, the prospects, the not-placed, or everyone. */
async function _cdList(bot, chatId, userId, messageId, key, pageNo, map, scope) {
  const region = require('../services/customerRegion');
  const customerScope = require('../services/customerScope');
  const { mdEscape } = require('../utils/flowKit');
  const k = region.classify(await customersRepo.getAll(), map);
  const isAdm = scope === null;
  const myProspects = () => k.prospects.filter((c) => [...region.regionsOfStores(c.stores, map.placeRegion)].some((r) => scope.includes(r)));
  let list; let title; let sub;
  if (key === '__p__') {
    list = isAdm ? k.prospects : myProspects();
    title = '🆕 Prospects'; sub = `🆕 Prospects — ${list.length} customers`;
  } else if (key === '__u__' && isAdm) {
    list = k.notPlaced; title = '❔ Not placed yet'; sub = `❔ Not placed yet — ${list.length} customers`;
  } else if (key === '__all__' && isAdm) {
    list = k.all; title = '🌐 All customers'; sub = `Every store — ${list.length} customers`;
  } else if (k.byRegion.has(key) && (isAdm || scope.includes(key))) {
    list = k.byRegion.get(key); title = `🏙 ${key}`;
    const places = (map.regions.find((r) => r.name === key) || { places: [] }).places;
    sub = `${mdEscape(places.join(' · ')) || mdEscape(key)} — ${list.length} customers`;
  } else {
    // Not theirs to see (an employee tapping another region, or a stale chip).
    await showCustomerDetailsPicker(bot, chatId, userId, messageId);
    return;
  }
  const pg = region.page(list, pageNo);
  region.rememberNav(userId, { key, page: pg.page });
  const rows = [];
  for (let i = 0; i < pg.items.length; i += 2) {
    const chip = (c) => ({ text: customerScope.chipLabel(c), callback_data: `cd:c:${c.name.slice(0, CB_NAME_MAX)}` });
    const row = [chip(pg.items[i])];
    if (pg.items[i + 1]) row.push(chip(pg.items[i + 1]));
    rows.push(row);
  }
  if (pg.pages > 1) {
    const nav = [];
    if (pg.page > 0) nav.push({ text: '◀ Back', callback_data: `cd:pg:${key}:${pg.page - 1}` });
    if (pg.page < pg.pages - 1) nav.push({ text: 'Next ▶', callback_data: `cd:pg:${key}:${pg.page + 1}` });
    rows.push(nav);
  }
  const foot = [];
  if (isAdm || (scope && scope.length > 1)) foot.push({ text: '🏙 Change region', callback_data: 'cd:pk:home' });
  else if (scope && scope.length === 1 && key !== '__p__') foot.push({ text: `🆕 Prospects · ${myProspects().length}`, callback_data: 'cd:rg:__p__' });
  else if (scope && scope.length === 1) foot.push({ text: `🏙 ${scope[0]}`, callback_data: `cd:rg:${scope[0].slice(0, CB_NAME_MAX)}` });
  foot.push({ text: '🏠 Menu', callback_data: 'act:__back__' });
  rows.push(foot);
  const pageLine = pg.pages > 1 ? ` · page ${pg.page + 1} of ${pg.pages} · ${pg.range}` : '';
  const empty = pg.total ? '' : '\n\n_No customers here yet._';
  const hint = (scope && !scope.length) ? '\n\n_Your Users row names no store — ask an admin to attach one, then your region appears here._' : '';
  await _cdSend(bot, chatId, messageId, `👤 Customer Details · ${title}\n${sub}${pageLine}${empty}${hint}`, rows);
}
/** 🏙 Change store — the places a prospect can be re-placed in (A–Z). */
async function _cdPlaces() {
  // WH-R1 — a removed store is not a customer's store.
  return require('../services/warehouseRegistry').pickable(await _cdPlacesAll());
}
/** The same places with the removed ones kept: the index a 🏙 Change store chip carries. */
async function _cdPlacesAll() {
  try {
    const places = await require('../services/locationService').allPlaces();
    return places.filter((p) => p.status !== 'closed').map((p) => p.name).sort((a, b) => a.localeCompare(b, 'en'));
  } catch (_) { return []; }
}
/**
 * Render one tab of the customer-details card by editing the same message
 * in place. Delegates to the existing send*Report functions, which already
 * understand `editMessageId` + `extraButtons` (the per-tab footer).
 */
async function renderCustomerCard(bot, chatId, messageId, customerName, tab = 'h', viewerId = null) {
  // CRM-R1 — the 🏙 line (stores / provisional / not placed) and, for a
  // prospect the viewer may re-place, the 🏙 Change store chip.
  const viewer = String(viewerId || chatId);
  let topLine = '';
  let changeStore = false;
  let businessCard = false;
  let placesOf = '';
  let placeLines = '';
  try {
    const region = require('../services/customerRegion');
    const c = await customersRepo.findByName(customerName);
    if (c) {
      topLine = region.storesLine(c);
      // The request that added a customer who has not bought yet: who raised
      // it, and (PRS-1) the business card it carries. One queue read.
      const who = region.hasBought(c) ? null : await region.addedBy(c.name);
      businessCard = !!(who && who.card);
      if (!region.hasBought(c) && Array.isArray(c.stores) && c.stores.length) {
        if (who) topLine += ` — added by ${who.by}${who.at ? `, ${fmtDate(who.at)}` : ''}`;
        else if (c.created_at) topLine += ` — added ${fmtDate(c.created_at)}`;
      }
      const map = await region.regionMap();
      const scope = await region.viewerRegions(viewer, map.placeRegion);
      changeStore = !region.hasBought(c) && region.mayTouch(scope, c, map.placeRegion);
      // TAG-1 — one line for each approved place, and the map button for who may open it.
      const shops = await require('../services/shopPlaces').onCustomerCard(c, viewer, { chatId, bot });
      if (shops.lines.length) placeLines = `\n${shops.lines.join('\n')}`;
      if (shops.map) placesOf = c.customer_id;
    }
  } catch (_) { topLine = ''; }
  const footer = _cdTabFooter(customerName, { changeStore, businessCard, placesOf });
  const draw = async (lines) => {
    const baseOpts = { editMessageId: messageId, extraButtons: footer, topLine: topLine + lines };
    if (tab === 'p') {
      await sendCustomerPatternReport(bot, chatId, customerName, baseOpts);
    } else if (tab === 'n') {
      await sendCustomerNotesReport(bot, chatId, customerName, baseOpts);
    } else {
      // 'h' (history) is the default tab.
      await sendCustomerHistoryReport(bot, chatId, customerName, baseOpts);
    }
  };
  try { await draw(placeLines); } catch (e) {
    // TAG-1 — long notes and the places together can be more than one message holds: the card without the places.
    if (!placeLines || !/too long/i.test(String(e && e.message))) throw e;
    await draw('');
  }
}

/* ─── Design Picker for Report Buttons ────────────────────────────────────
 * Shared picker used by button-triggered reports that need a design pick
 * (list_packages, check_stock). Emits callback_data `<prefix>:<design>` and
 * `<prefix>:__more__` to expand the full list. In-place edits supported.
 */
const DESIGN_PICKER_PROMPTS = {
  lpk: { icon: '📋', label: 'List Bales', prompt: 'Pick a design to see its Bales:' },
  cks: { icon: '📦', label: 'Check Stock',   prompt: 'Pick a design to see available stock:' },
};

async function showDesignPickerForReport(bot, chatId, prefix, showAll = false, messageId = null) {
  const meta = DESIGN_PICKER_PROMPTS[prefix];
  if (!meta) return;

  const raw = await inventoryRepository.getDistinctDesigns();
  const designs = [...new Set(raw.map((d) => (d.design || '').trim()).filter(Boolean))].sort();

  if (!designs.length) {
    const msg = 'No designs found in inventory.';
    if (messageId) {
      await bot.editMessageText(msg, {
        chat_id: chatId, message_id: messageId,
        reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
      }).catch(() => {});
    } else {
      await bot.sendMessage(chatId, msg, { reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] } });
    }
    return;
  }

  const MAX_VISIBLE = 12;
  const visible = showAll ? designs : designs.slice(0, MAX_VISIBLE);

  // Decorate designs that have an active photo with a 🖼 view button.
  let activeDesigns = new Set();
  try {
    const active = await designAssetsRepo.list('active');
    activeDesigns = new Set(active.map((a) => String(a.design).toUpperCase()));
  } catch (_) { /* graceful */ }

  // DCAT-1: append the category label to each chip ("80045 · Senator").
  let pickerCats = new Map();
  try { pickerCats = await designCategoriesRepo.getMap(); } catch (_) { /* bare chips */ }

  const rows = [];
  for (let i = 0; i < visible.length; i += 3) {
    const row = [];
    for (let j = i; j < i + 3 && j < visible.length; j++) {
      const d = visible[j];
      const hasPhoto = activeDesigns.has(d.toUpperCase());
      const cat = pickerCats.get(designCategoriesRepo.normalizeDesign(d)) || '';
      const chip = cat ? `${d} · ${cat}` : d;
      row.push({ text: hasPhoto ? `🖼 ${chip}` : chip, callback_data: `${prefix}:${d.slice(0, 55)}` });
    }
    rows.push(row);
  }
  if (!showAll && designs.length > MAX_VISIBLE) {
    rows.push([{ text: `📋 See All (${designs.length})`, callback_data: `${prefix}:__more__` }]);
  }
  // Navigation footer — return to the Inventory hub or the greeting menu.
  rows.push(menuNav.hubAndMenuFooterRow('inventory', 'Inventory'));

  const text = `${meta.icon} *${meta.label}*\n\n${meta.prompt}${activeDesigns.size ? '\n\n_🖼 = product photo on file. Tap to use; tap and hold to copy the design number._' : ''}`;
  const opts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };

  if (messageId) {
    await bot.editMessageText(text, { chat_id: chatId, message_id: messageId, ...opts }).catch(async () => {
      await bot.sendMessage(chatId, text, opts);
    });
  } else {
    await bot.sendMessage(chatId, text, opts);
  }
}

/** Reusable List Packages report — mirrors the text intent handler. */
async function sendListPackagesReport(bot, chatId, design, shade = null) {
  // Footer: back to the design list (re-opens the picker) or out to the menu.
  const navFooter = { inline_keyboard: [[
    { text: '⬅ Back to designs', callback_data: 'lpk:__designs__' },
    { text: '🏠 Menu', callback_data: 'act:__back__' },
  ]] };
  const packages = await inventoryService.listPackages(design, shade);
  if (!packages.length) {
    await bot.sendMessage(chatId, `No Bales found for design ${design}${shade ? ' ' + shade : ''}.`,
      { reply_markup: navFooter });
    return;
  }
  // UX-2 (item 8) — one bullet per bale, the Σ tally in rule-6c grammar.
  let reply = `📋 *Bales · ${design}${shade ? ` · shade ${shade}` : ''}*\n\n`;
  packages.forEach((p) => {
    reply += `  • ${p.packageNo} · ${p.warehouse} · ${p.available}/${p.total}t · ${fmtQty(p.availableYards)} yds\n`;
  });
  const totalAvail = packages.reduce((s, p) => s + p.availableYards, 0);
  reply += `\nΣ ${unitDisplayService.formatCounts({ bales: packages.length })} · ${fmtQty(totalAvail)} yds`;
  await sendLong(bot, chatId, reply, { parse_mode: 'Markdown', reply_markup: navFooter });
}

/** Design-level selling price line for Check Stock (quoted price, not sold price). */
function fmtSellingHeaderLine({ price, mixed }) {
  if (!price) return 'Selling: not set\n';
  return `Selling: ${money.saleRate(price)}${mixed ? ' ·varies' : ''}\n`;
}

/** Reusable Check Stock report — qty breakdown only; value totals live in Stock Value report. */
async function sendCheckStockReport(bot, chatId, design, userId = null) {
  // Footer: back to the design list (re-opens the picker) or out to the menu.
  const navFooter = { inline_keyboard: [[
    { text: '⬅ Back to designs', callback_data: 'cks:__designs__' },
    { text: '🏠 Menu', callback_data: 'act:__back__' },
  ]] };
  const stock = await inventoryService.checkStock({ design });
  if (!stock || stock.totalThans === 0) {
    await bot.sendMessage(chatId, `⚠️ No available stock for design ${design}.`,
      { reply_markup: navFooter });
    return;
  }
  const canSelling = userId ? pricingService.canSeeSalePrice(userId) : false;
  // DCAT-1: show the admin-approved category next to the design number.
  const stockCat = await designCategoriesRepo.categoryOf(design);
  const allInv = await inventoryRepository.getAll();
  // UX-2 (item 7) — ONE quantity grammar (rule 6c, OPEN_ITEMS 12f): the
  // labeller prints "7B" on bale warehouses, "28t" where thans are visible,
  // "4B + 8t" for a mix — never both units for the same stock.
  const qty = await unitDisplayService.createQtyLabeller(allInv);
  const avail = allInv.filter((r) => r.status === 'available' && r.design === design);
  let nameMap = new Map();
  try { nameMap = buildShadeNameMap(await designAssetsRepo.findActive(design)); } catch (_) { /* no catalog: bare shade numbers */ }

  let reply = `📦 *Stock · ${design}${stockCat ? ` · ${stockCat}` : ''}*\n`;
  if (canSelling) {
    const sp = pricingService.resolveSalePrice(allInv, design);
    reply += fmtSellingHeaderLine(sp);
  }
  reply += `Available Σ ${qty(avail, { holding: true })} · ${fmtQty(stock.totalYards)} yds\n`; // TV-9

  if (avail.length) {
    const byShade = new Map();
    for (const r of avail) {
      const sh = r.shade || '-';
      if (!byShade.has(sh)) byShade.set(sh, { rows: [], yards: 0, warehouses: new Set() });
      const s = byShade.get(sh);
      s.rows.push(r);
      s.yards += r.yards || 0;
      s.warehouses.add(r.warehouse);
    }
    reply += `\n*By shade*\n`;
    for (const [sh, s] of [...byShade.entries()].sort((a, b) => b[1].yards - a[1].yards)) {
      const whList = [...s.warehouses].join(', ');
      reply += `  • ${formatShadeRef(sh, nameMap.get(String(sh)))} · ${qty(s.rows, { holding: true })} · ${fmtQty(s.yards)} yds · ${whList}\n`;
    }
  }

  // TRF-2 — bales mid-transfer sit at the destination as in_transit:
  // visible here so the receiving team can see what's coming, but not
  // sellable until the receiver confirms. Counted as travelling bales
  // whatever the destination's display unit.
  const inTransit = allInv.filter((r) => r.status === 'in_transit' && r.design === design);
  if (inTransit.length) {
    const byDest = new Map();
    for (const r of inTransit) {
      if (!byDest.has(r.warehouse)) byDest.set(r.warehouse, []);
      byDest.get(r.warehouse).push(r);
    }
    const parts = [...byDest.entries()].map(([w, rows]) => `${qty(rows, { thanWarehouses: new Set() })} → ${w}`);
    reply += `🚚 In transit ${parts.join(' · ')}\n`;
  }
  await sendLong(bot, chatId, reply, { parse_mode: 'Markdown', reply_markup: navFooter });
}

const STOCK_VALUE_PAGE_SIZE = 10;

/** Reports hub — Step 1: designs ranked by stock value (paginated). */
async function startStockValueFlow(bot, chatId, userId, messageId = null) {
  if (!pricingService.canSeeSalePrice(userId)) {
    await bot.sendMessage(chatId, 'Stock Value is available to admins only.');
    return;
  }
  const page = 0;
  sessionStore.set(userId, { type: 'stock_value', step: 'list', page, flowMessageId: messageId || null });
  await renderStockValueList(bot, chatId, userId, page);
}

async function renderStockValueList(bot, chatId, userId, page) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'stock_value') return;

  const allInv = await inventoryRepository.getAll();
  const summaries = stockValueReport.computeDesignSummaries(allInv);
  const { grandValue, grandYards, designCount } = stockValueReport.computeGrandTotals(summaries);

  if (!summaries.length) {
    await editOrSend(bot, chatId, session.flowMessageId,
      '💰 *Stock Value*\n\n_No available stock in inventory._',
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
        [{ text: '❌ Close', callback_data: 'svr:cancel' }],
        menuNav.backToMenuRow(),
      ] } });
    return;
  }

  let activeDesigns = new Set();
  try {
    const active = await designAssetsRepo.list('active');
    activeDesigns = new Set(active.map((a) => String(a.design).toUpperCase()));
  } catch (_) { /* graceful */ }

  const totalPages = Math.max(1, Math.ceil(summaries.length / STOCK_VALUE_PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = summaries.slice(safePage * STOCK_VALUE_PAGE_SIZE, (safePage + 1) * STOCK_VALUE_PAGE_SIZE);

  let text = '💰 *Stock Value*\n';
  text += `_Selling × available yards. Tap a design to drill into shade detail._${saleLegendLine()}\n\n`;

  for (const s of slice) {
    const hasPhoto = activeDesigns.has(String(s.design).toUpperCase());
    const icon = hasPhoto ? '🖼 ' : '';
    const sellStr = s.priceSet
      ? `${money.saleRate(s.dominantSelling)}${s.varies ? ' ·varies' : ''}`
      : 'price not set';
    text += `${icon}*${s.design}* — ${money.sale(s.value)} (${fmtQty(s.availYards)} yds · ${sellStr})\n`;
  }

  if (totalPages > 1) {
    text += `\n_Page ${safePage + 1} of ${totalPages}_\n`;
  }
  text += `\n🧮 *Grand Total:* ${money.sale(grandValue)} · ${fmtQty(grandYards)} yds · ${designCount} design${designCount === 1 ? '' : 's'}`;

  const rows = slice.map((s) => ([{
    text: `${s.design} · ${money.sale(s.value)}`,
    callback_data: `svr:dg:${s.design.slice(0, 50)}`,
  }]));

  const nav = [];
  if (safePage > 0) nav.push({ text: '⬅ Prev', callback_data: `svr:pg:${safePage - 1}` });
  if (safePage < totalPages - 1) nav.push({ text: 'Next ➡', callback_data: `svr:pg:${safePage + 1}` });
  if (nav.length) rows.push(nav);
  rows.push([{ text: '🔄 Refresh', callback_data: `svr:pg:${safePage}` }]);
  rows.push([{ text: '❌ Close', callback_data: 'svr:cancel' }]);
  rows.push(menuNav.backToMenuRow());

  session.page = safePage;
  sessionStore.set(userId, session);
  await editOrSend(bot, chatId, session.flowMessageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/** Reports hub — Step 2: shade-level value breakdown for one design. */
async function showStockValueDesign(bot, chatId, userId, design) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'stock_value') return;

  const allInv = await inventoryRepository.getAll();
  const bd = stockValueReport.computeShadeBreakdown(allInv, design);

  if (!bd.rows.length) {
    await editOrSend(bot, chatId, session.flowMessageId,
      `💰 *Stock Value — ${design}*\n\n_No available stock for this design._`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '⬅ Back', callback_data: 'svr:back' }]] } });
    return;
  }

  session.step = 'design';
  session.drillDesign = design;
  sessionStore.set(userId, session);

  let text = `💰 *Stock Value — Design ${bd.design}*\n\n`;
  if (bd.dominantSelling > 0) {
    text += `Selling: ${money.saleRate(bd.dominantSelling)}${bd.varies ? ' ·varies' : ''}\n`;
  } else {
    text += 'Selling: not set\n';
  }
  text += `Available: ${bd.availPkgs} Bales · ${fmtQty(bd.availYards)} yds · ${money.sale(bd.designTotal)}\n\n`;
  text += '*By shade (value-ranked):*\n';

  for (const row of bd.rows) {
    let line = `  Shade ${row.shade}: ${row.pkgs} Bales · ${fmtQty(row.yards)} yds · ${money.sale(row.value)}`;
    if (row.differsFromDominant && row.sellingPrice > 0) {
      line += ` _(Selling: ${money.saleRate(row.sellingPrice)})_`;
    }
    text += `${line}\n`;
  }
  text += `\n🧮 *Design Total:* ${money.sale(bd.designTotal)}`;

  await editOrSend(bot, chatId, session.flowMessageId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [{ text: '⬅ Back to all designs', callback_data: 'svr:back' }],
      [{ text: '❌ Close', callback_data: 'svr:cancel' }],
    ] },
  });
}

/** Reusable Mark-Order-Delivered executor — shared by text intent and button. */
async function executeMarkOrderDelivered(bot, chatId, userId, orderId) {
  const order = await ordersRepo.getById(orderId);
  if (!order) {
    await bot.sendMessage(chatId, `Order ${orderId} not found.`);
    return;
  }
  if (order.salesperson_id !== userId) {
    await bot.sendMessage(chatId, 'You can only mark your own assigned orders as delivered.');
    return;
  }
  if (order.status === 'delivered') {
    await bot.sendMessage(chatId, `Order ${orderId} is already marked as delivered.`);
    return;
  }
  if (order.status !== 'accepted') {
    await bot.sendMessage(chatId, `Order ${orderId} must be accepted before it can be marked delivered. Current status: ${order.status}`);
    return;
  }
  await ordersRepo.updateStatus(orderId, 'delivered', { delivered_at: new Date().toISOString() });
  await bot.sendMessage(chatId, `✅ Order ${orderId} marked as delivered.`);
  await adminFeed.notify(bot, 'order.delivered',
    `📦 Order *${orderId}* has been delivered.\n\nDesign: ${order.design}\nCustomer: ${order.customer}\nQty: ${order.quantity}\nDelivered by: ${order.salesperson_name}`,
    { parse_mode: 'Markdown' });
}

/** Picker showing the user's own pending (accepted, not delivered) orders. */
async function showMarkDeliveredPicker(bot, chatId, userId) {
  const all = await ordersRepo.getAll();
  const mine = all.filter((o) => o.salesperson_id === userId && o.status === 'accepted');
  if (!mine.length) {
    await bot.sendMessage(chatId, 'You have no accepted orders awaiting delivery.');
    return;
  }
  mine.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));

  let header = '📦 *Mark Order Delivered*\n\nPick an order to mark as delivered:\n\n';
  const rows = [];
  const MAX = 10;
  for (const o of mine.slice(0, MAX)) {
    const date = fmtDate(o.created_at) || (o.created_at || '').slice(0, 10);
    header += `• *${o.order_id}* — ${o.design}${o.shade ? ' ' + o.shade : ''} | ${o.customer} | Qty ${o.quantity} | ${date}\n`;
    rows.push([{ text: `✅ ${o.order_id} — ${o.customer}`, callback_data: `mdo:${o.order_id}` }]);
  }
  if (mine.length > MAX) header += `\n_Showing first ${MAX} of ${mine.length}_`;
  rows.push(menuNav.backToMenuRow());
  await bot.sendMessage(chatId, header, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/** Handle text replies during an active order creation session. Returns true if consumed. */
async function showOrderSalespersonPicker(bot, chatId, userId) {
  const users = await usersRepository.getAll();
  const adminIds = new Set(config.access.adminIds || []);
  const active = users.filter((u) => {
    if (String(u.status || 'active').trim().toLowerCase() !== 'active') return false;
    if (adminIds.has(u.user_id)) return true;
    return usersRepository.inDepartment(u, 'Sales');
  });
  // SRF-SP2 (owner, 11-Sep-2026) — rule 9b: the submitter is offered first
  // ("🙋 Me") when they can be a seller (admin or Sales), then "👤 Customer
  // direct" for the customer who came on their own, then the list without
  // the submitter. The Me chip reuses the id payload when the submitter has
  // a Users row; an admin without one taps os:__me__ and the handler
  // resolves their id and name.
  const uid = String(userId);
  const meRow = active.find((u) => String(u.user_id) === uid) || null;
  const meIsSeller = !!meRow || adminIds.has(uid);
  const others = active.filter((u) => String(u.user_id) !== uid);
  if (!active.length && !meIsSeller) {
    await bot.sendMessage(chatId, '⚠️ No salespersons found (Sales dept or admin). Ask admin to assign users.');
    sessionStore.clear(userId);
    return;
  }
  const rows = [];
  if (meIsSeller) {
    rows.push([meRow
      ? { text: meRow.name ? `🙋 Me · ${meRow.name}` : '🙋 Me', callback_data: `os:${uid}` }
      : { text: '🙋 Me', callback_data: 'os:__me__' }]);
  }
  rows.push([{ text: '👤 Customer direct', callback_data: 'os:__direct__' }]);
  for (let i = 0; i < others.length; i += 2) {
    const row = [{ text: `🧑 ${others[i].name}`, callback_data: `os:${others[i].user_id}` }];
    if (others[i + 1]) row.push({ text: `🧑 ${others[i + 1].name}`, callback_data: `os:${others[i + 1].user_id}` });
    rows.push(row);
  }
  rows.push([
    { text: '⬅️ Back', callback_data: 'obb:quantity' },
    { text: '❌ Cancel', callback_data: 'ocanc:1' },
  ]);
  await bot.sendMessage(chatId, '🧑 *Who sold it?*', {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

async function handleOrderFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'order_flow') return false;

  if (text.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, 'Order creation cancelled.');
    return true;
  }

  /* ─── Proper new-customer flow with approval gate (Batch 5) ─── */
  // CON-2 (19-Nov-2026) — the private new-customer name / phone steps that
  // lived here are gone: ➕ New customer opens the one ➕ Add Contact door.

  /* ─── Custom quantity (tapped "Custom" in presets) ─── */
  if (session.step === 'quantity_custom') {
    const qty = text.trim();
    if (!qty || isNaN(Number(qty)) || Number(qty) <= 0) {
      await bot.sendMessage(chatId, 'Please enter a valid positive number for quantity.');
      return true;
    }
    session.quantity = qty;
    session.step = 'salesperson';
    sessionStore.set(userId, session);
    await showOrderSalespersonPicker(bot, chatId, userId);
    return true;
  }

  /* ─── Legacy text step kept for back-compat with any stale sessions ─── */
  if (session.step === 'customer_new') {
    const picked = await resolveCustomerTyped(bot, chatId, userId, session, text);
    if (!picked.ok) return true;
    session.customer = picked.customer.name;
    session.customerId = picked.customer.customer_id;
    session.step = 'quantity';
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, `Customer: *${session.customer}*\n\nEnter quantity:`, { parse_mode: 'Markdown' });
    return true;
  }

  if (session.step === 'quantity') {
    const qty = text.trim();
    if (!qty || isNaN(Number(qty)) || Number(qty) <= 0) {
      await bot.sendMessage(chatId, 'Please enter a valid positive number for quantity.');
      return true;
    }
    session.quantity = qty;
    session.step = 'salesperson';
    sessionStore.set(userId, session);
    await showOrderSalespersonPicker(bot, chatId, userId);
    return true;
  }

  if (session.step === 'date_custom') {
    const parsed = parseLedgerDate(text.trim());
    if (!parsed) {
      await bot.sendMessage(chatId, 'Could not parse date. Use DD-MM-YYYY or YYYY-MM-DD format.');
      return true;
    }
    session.scheduled_date = parsed;
    session.step = 'confirm';
    sessionStore.set(userId, session);
    await showOrderSummary(bot, chatId, session);
    return true;
  }

  return false;
}

async function showOrderSummary(bot, chatId, session) {
  let summary = `*Supply Order Summary*\n\n`;
  summary += `Design: ${session.design}${session.shade ? ' ' + session.shade : ''}\n`;
  summary += `Customer: ${session.customer}\n`;
  summary += `Quantity: ${session.quantity}\n`;
  summary += `Salesperson: ${session.salesperson_name}\n`;
  summary += `Payment: ${session.payment_status}\n`;
  summary += `Scheduled Date: ${session.scheduled_date}\n`;
  const keyboard = { inline_keyboard: [[
    { text: '✅ Confirm Order', callback_data: `oconf:1` },
    { text: '❌ Cancel', callback_data: `ocanc:1` },
  ]] };
  await bot.sendMessage(chatId, summary, { parse_mode: 'Markdown', reply_markup: keyboard });
}

// ─── Receipt Upload Flow ────────────────────────────────────────────────────
// (downloadTelegramFile is now imported from ../utils/telegramFiles — used by
// receipt, sale-doc, and design-asset upload flows.)

/**
 * CON-2 — the order flow's customer picker as a function, for a paused
 * order returning to it (the two tap handlers draw the same card inline).
 */
async function showOrderCustomerPicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'order_flow') return;
  let customerNames = await transactionsRepo.getCustomersByDesign(session.design);
  let label = 'past buyers shown';
  if (!customerNames.length) {
    const allCust = await require('../repositories/customersRepository').getAll();
    customerNames = allCust.filter((c) => c.status === 'Active' && c.name).map((c) => c.name);
    if (customerNames.length) label = 'registered customers shown';
  }
  const rows = [];
  for (let i = 0; i < customerNames.length; i += 2) {
    const row = [{ text: customerNames[i], callback_data: `oc:${customerNames[i].slice(0, 50)}` }];
    if (customerNames[i + 1]) row.push({ text: customerNames[i + 1], callback_data: `oc:${customerNames[i + 1].slice(0, 50)}` });
    rows.push(row);
  }
  if (rows.length > 20) rows.splice(20);
  rows.push([{ text: '➕ New customer', callback_data: 'oc:__new__' }]);
  rows.push([
    { text: '⬅️ Back', callback_data: 'obb:design' },
    { text: '❌ Cancel', callback_data: 'ocanc:1' },
  ]);
  await bot.sendMessage(chatId, `Design: *${session.design}*\n\nSelect customer (${label}):`, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function startReceiptFlow(bot, chatId, userId, messageId = null) {
  sessionStore.set(userId, { type: 'receipt_flow', step: 'customer', createdBy: userId });
  await showReceiptCustomerPicker(bot, chatId, userId, false, messageId);
}

/** Customer picker for the receipt flow, top-buyers-first with See-More pagination. */
async function showReceiptCustomerPicker(bot, chatId, userId, showAll = false, messageId = null) {
  const customersRepoLocal = require('../repositories/customersRepository');
  const allCust = await customersRepoLocal.getAll();
  const active = allCust.filter((c) => (c.status || 'Active').toLowerCase() === 'active' && c.name);

  // Rank by recent purchase volume if transactions repo has data.
  let ranked = active;
  try {
    const txs = await transactionsRepo.getAll();
    const totals = {};
    txs.forEach((t) => {
      const name = (t.customer || '').trim();
      if (!name) return;
      totals[name] = (totals[name] || 0) + (Number(t.qty) || 0);
    });
    ranked = [...active].sort((a, b) => (totals[b.name] || 0) - (totals[a.name] || 0));
  } catch (_) { /* keep unsorted if transactions fetch fails */ }

  const CAP = showAll ? ranked.length : 10;
  const visible = ranked.slice(0, CAP);
  const rows = [];
  for (let i = 0; i < visible.length; i += 2) {
    const row = [{ text: `👤 ${visible[i].name}`, callback_data: `rcc:${visible[i].name.slice(0, 50)}` }];
    if (visible[i + 1]) row.push({ text: `👤 ${visible[i + 1].name}`, callback_data: `rcc:${visible[i + 1].name.slice(0, 50)}` });
    rows.push(row);
  }
  if (!showAll && ranked.length > CAP) {
    rows.push([{ text: `📋 See all ${ranked.length} customers`, callback_data: 'rcc:__more__' }]);
  }
  rows.push([{ text: '➕ Register New Customer', callback_data: 'rcc:__new__' }]);
  rows.push([{ text: '❌ Cancel', callback_data: 'rccanc:0' }]);
  rows.push(menuNav.backToMenuRow());

  const label = showAll ? 'All customers' : 'Top customers (by volume)';
  const text = `🧾 *Upload Payment Receipt*\n\nSelect customer — ${label}:`;
  await editOrSend(bot, chatId, messageId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

async function handleReceiptFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'receipt_flow') return false;

  if (text.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, 'Receipt upload cancelled.');
    return true;
  }

  // CON-2 (19-Nov-2026) — the private new-customer name / phone steps that
  // lived here are gone: ➕ Register New Customer opens the one ➕ Add
  // Contact door.

  /* ─── Legacy step kept for back-compat ─── */
  if (session.step === 'customer_new') {
    const picked = await resolveCustomerTyped(bot, chatId, userId, session, text);
    if (!picked.ok) return true;
    session.customer = picked.customer.name;
    session.customerId = picked.customer.customer_id;
    session.step = 'amount';
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, `Customer: *${session.customer}*\n\nEnter the payment amount received (NGN):`, { parse_mode: 'Markdown' });
    return true;
  }

  if (session.step === 'amount') {
    const amount = parseFloat(text.replace(/[,]/g, ''));
    if (isNaN(amount) || amount <= 0) {
      await bot.sendMessage(chatId, 'Please enter a valid positive amount (e.g. 50000).');
      return true;
    }
    session.amount = amount;
    session.step = 'bank';
    sessionStore.set(userId, session);
    const allSettings = await settingsRepo.getAll();
    const banks = (allSettings.BANK_LIST || '').split(',').map((b) => b.trim()).filter(Boolean);
    const bankRows = [];
    const allBankOpts = [...banks, 'Cash'];
    for (let i = 0; i < allBankOpts.length; i += 3) {
      const row = [];
      for (let j = i; j < i + 3 && j < allBankOpts.length; j++) {
        row.push({ text: allBankOpts[j], callback_data: `rcb:${allBankOpts[j].slice(0, 50)}` });
      }
      bankRows.push(row);
    }
    await bot.sendMessage(chatId, `Amount: *${money.sale(amount)}*\n\nPayment received in which account?`, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: bankRows },
    });
    return true;
  }

  if (session.step === 'file') {
    await bot.sendMessage(chatId, 'Please send a *photo* or *PDF document* of the receipt.', { parse_mode: 'Markdown' });
    return true;
  }

  return false;
}

function showReceiptSummary(bot, chatId, userId, session) {
  const fileLabel = session.file_type === 'document' ? '📄 PDF attached' : '📷 Photo attached';
  const summary = `🧾 *Payment Receipt Summary*\n\n` +
    `👤 Customer: *${session.customer}*\n` +
    `💰 Amount: *${money.sale(session.amount)}*\n` +
    `🏦 Account: *${session.bank_account}*\n` +
    `📎 File: ${fileLabel}\n` +
    `👷 Uploaded by: ${session.uploaded_by_name} (${session.uploaded_by_id})\n` +
    `📅 Date: ${fmtDate(new Date().toISOString())}\n\n` +
    `Confirm and submit for approval?`;
  const keyboard = { inline_keyboard: [[
    { text: '✅ Confirm & Submit', callback_data: 'rcconf:1' },
    { text: '❌ Cancel', callback_data: 'rccanc:1' },
  ]] };
  return bot.sendMessage(chatId, summary, { parse_mode: 'Markdown', reply_markup: keyboard });
}

/**
 * ATT-C4 — handle incoming location messages (Telegram `msg.location`).
 * Routes to the attendance flows that await a GPS share; anything else
 * is ignored (locations were previously dropped at the webhook).
 */
async function handleLocationMessage(bot, msg) {
  const userId = String(msg.from?.id || '');
  if (!auth.isAllowed(userId)) {
    // Right after a restart the staff list may not be read yet, and a shared position was dropped
    // without a word (TAG-1): wait for that first read, once. Later this costs nothing.
    await require('../services/auditFinalPdf').ensureUsersRead().catch(() => {});
    if (!auth.isAllowed(userId)) return;
  }
  const session = sessionStore.get(userId);
  if (session && session.type === 'attendance_flow' && session.step === 'await_gps') {
    const attendanceFlow = require('../flows/attendanceFlow');
    await attendanceFlow.handleLocation(bot, msg);
    return;
  }
  if (session && session.type === 'attendance_admin_flow' && session.step === 'await_gps_admin') {
    const attendanceAdminFlow = require('../flows/attendanceAdminFlow');
    await attendanceAdminFlow.handleLocation(bot, msg);
    return;
  }
  // Mark Attendance is open at another of its steps (its places, its photo): nobody's, as before.
  if (session && (session.type === 'attendance_flow' || session.type === 'attendance_admin_flow')) return;
  // TAG-1 — no attendance step waits: the position is 🏪 Tag a Shop's, when that person opened
  // the tile (the flow keeps that in the database, so it is asked with no session too).
  await require('../flows/shopTagFlow').handleLocation(bot, msg);
}

/**
 * Handle incoming photo or document messages.
 * Routes to active receipt_flow or sale_flow sessions that await a file.
 */
async function handleFileMessage(bot, msg) {
  const chatId = msg.chat?.id;
  const userId = String(msg.from?.id || '');
  bot = navGuard.wrap(bot, { chatId, userId }); // NAV-1

  if (!auth.isAllowed(userId)) {
    // MYP-1 §16 — linked people are view-only; a photo does nothing.
    try {
      const linked = await require('../services/linkedAccessService').infoFor(userId);
      if (linked) {
        await bot.sendMessage(chatId, '🧵 Your access is view-only — tap 🧵 My Collection to see your designs.');
        return;
      }
    } catch (_) { /* fall through to the refusal */ }
    await bot.sendMessage(chatId, 'You are not authorized to use this bot.');
    return;
  }

  const session = sessionStore.get(userId);

  // PAY-1 — the optional bill/invoice attached while raising a payment.
  if (session && session.type === 'payment_flow') {
    const handled = await require('../flows/paymentFlow').handleFile(bot, chatId, userId, msg);
    if (handled) return;
  }

  if (session && session.type === 'design_asset_flow' && session.step === 'photo') {
    const handled = await handleDesignAssetPhotoMessage(bot, chatId, userId, msg);
    if (handled) return;
  }

  // SHP-1 — Shade Photos: a photo OR an image document (the full-quality path).
  if (session && session.type === 'shade_photo_flow') {
    // The flow decides by step (a second picture mid-processing is refused,
    // one during the preview is a retake).
    const handled = await require('../flows/shadePhotoFlow').handleFile(bot, chatId, userId, msg);
    if (handled) return;
  }

  // EDB-1 — the label photo that evidences a bale edit.
  if (session && session.type === 'edit_bale_flow' && session.step === 'photo') {
    const handled = await require('../flows/editBaleFlow').handleFile(bot, chatId, userId, msg);
    if (handled) return;
  }

  // CAT-E1 — the sheet of a catalogue entry (a photo is answered, not read).
  if (session && session.type === 'catalogue_entry_flow') {
    const handled = await require('../flows/catalogueEntryFlow').handleFile(bot, msg);
    if (handled) return;
  }

  if (session && session.type === 'marketer_reg_flow' && (session.step === 'person_photo' || session.step === 'catalog_photo')) {
    const handled = await catalogFlows.handleCatalogFlowPhotoStep(bot, chatId, userId, msg);
    if (handled) return;
  }

  if (session && session.type === 'receipt_flow' && session.step === 'file') {
    let telegramFileId, fileType, mimeType;
    if (msg.photo && msg.photo.length) {
      const largest = msg.photo[msg.photo.length - 1];
      telegramFileId = largest.file_id;
      fileType = 'image';
      mimeType = 'image/jpeg';
    } else if (msg.document) {
      telegramFileId = msg.document.file_id;
      fileType = 'document';
      mimeType = msg.document.mime_type || 'application/pdf';
    } else {
      await bot.sendMessage(chatId, 'Please send a photo or PDF file.');
      return;
    }
    session.telegram_file_id = telegramFileId;
    session.file_type = fileType;
    session.mime_type = mimeType;
    session.step = 'confirm';
    sessionStore.set(userId, session);
    await showReceiptSummary(bot, chatId, userId, session);
    return;
  }

  // P2.5 — Bulk Receive: when a CSV/XLSX document arrives during an
  // active bulk_receive_flow session, route it to the flow's document
  // handler. handleDocument returns true when consumed so we short-
  // circuit; false leaves the document for other handlers (none today).
  if (session && session.type === 'bulk_receive_flow' && msg.document) {
    const handled = await bulkReceiveFlow.handleDocument(bot, msg);
    if (handled) return;
  }

  // TCSI-2: strict Add-stock flow — CSV upload routed to the new flow's
  // document handler, which adds R1/R2 inventory conflict scan on top of
  // upstream's bulkValidator before handing off to the dual-admin queue.
  if (session && session.type === 'add_stock:awaiting_file' && msg.document) {
    const addStockFlow = require('../flows/addStockFlow');
    const handled = await addStockFlow.handleDocument({ bot, chatId, userId, msg, session });
    if (handled) return;
  }

  // P5 — Photo Receive: accepts both compressed photos (msg.photo) and
  // documents (msg.document, including PDFs and full-quality images).
  // The flow's handleFile decides which is which.
  if (session && session.type === 'photo_receive_flow'
      && (msg.photo || msg.document)) {
    const handled = await photoReceiveFlow.handleFile(bot, msg);
    if (handled) return;
  }

  // TRF-3 — dispatch / receive load photo: when the transfer flow has armed
  // an await_doc session, route the uploaded photo/PDF to it.
  if (session && session.type === 'transfer_flow' && session.step === 'await_doc'
      && (msg.photo || msg.document)) {
    const handled = await require('../flows/transferFlow').handleFile(bot, msg);
    if (handled) return;
  }

  // SNAP-1 — bale label photo while Snap Sale awaits it.
  // ATT-C4 — attendance check-in photo (owner-requested verification).
  if (session && session.type === 'attendance_flow' && session.step === 'await_photo' && msg.photo) {
    const attendanceFlow = require('../flows/attendanceFlow');
    const handled = await attendanceFlow.handleFile(bot, msg);
    if (handled) return;
  }

  // SNAP-3 — a PDF document in Snap Sale takes the batch path.
  if (session && session.type === 'snap_sale_flow' && session.step === 'await_photo'
      && msg.document && /pdf/i.test(msg.document.mime_type || '')) {
    const snapSaleFlow = require('../flows/snapSaleFlow');
    const handled = await snapSaleFlow.handleFile(bot, msg);
    if (handled) return;
  }

  if (session && session.type === 'snap_sale_flow' && session.step === 'await_photo' && msg.photo) {
    const handled = await require('../flows/snapSaleFlow').handleFile(bot, msg);
    if (handled) return;
  }

  // PRS-1 — the prospect door's business card (a photo, or an image as a File).
  if (session && session.type === 'add_customer_flow' && session.prospect && session.step === 'card'
      && (msg.photo || msg.document)) {
    const handled = await handleAddProspectCard(bot, msg);
    if (handled) return;
  }

  // RET-4 — the return card's optional photo of the goods that came back.
  if (session && session.type === 'return_flow' && session.step === 'photo'
      && (msg.photo || (msg.document && /^image\//i.test(msg.document.mime_type || '')))) {
    const handled = await require('../flows/returnFlow').handlePhoto(bot, msg);
    if (handled) return;
  }
  // RET-5 — the typed multi-bale return's photo, same rule.
  if (session && session.type === 'return_bundle_flow' && session.step === 'photo'
      && (msg.photo || (msg.document && /^image\//i.test(msg.document.mime_type || '')))) {
    const handled = await require('../flows/returnBundleFlow').handlePhoto(bot, msg);
    if (handled) return;
  }

  // SELL-K1 — the Kano than sale now requires a sales bill before it queues;
  // route the photo/PDF to the flow while it is armed.
  if (session && session.type === 'bundle_sale_flow' && session.step === 'await_doc'
      && (msg.photo || msg.document)) {
    const handled = await require('../flows/bundleSaleFlow').handleFile(bot, msg);
    if (handled) return;
  }

  if (session && session.type === 'sale_flow' && session.awaitingDocument) {
    let telegramFileId, fileType, mimeType;
    if (msg.photo && msg.photo.length) {
      const largest = msg.photo[msg.photo.length - 1];
      telegramFileId = largest.file_id;
      fileType = 'image';
      mimeType = 'image/jpeg';
    } else if (msg.document) {
      telegramFileId = msg.document.file_id;
      fileType = 'document';
      mimeType = msg.document.mime_type || 'application/pdf';
    } else {
      const nag = await bot.sendMessage(chatId, 'Please send a photo or PDF file of the sales bill.');
      if (nag && nag.message_id) trackAux(userId, nag.message_id); // SJ-4 — swept at submit/cancel
      return;
    }
    session.sale_doc_file_id = telegramFileId;
    session.sale_doc_type = fileType;
    session.sale_doc_mime = mimeType;
    session.awaitingDocument = false;
    session.awaitingConfirmation = true;
    const summary = await salesFlow.buildSummary(session);
    const docLabel = fileType === 'document' ? '📄 PDF attached' : '📷 Photo attached';
    const keyboard = { inline_keyboard: [[
      { text: '✅ Confirm', callback_data: `confirm_sale:${userId}` },
      { text: '❌ Cancel', callback_data: `cancel_sale:${userId}` },
    ]] };
    const confirmCard = await bot.sendMessage(chatId, `${summary}\n\n📎 Sales bill: ${docLabel}`, { reply_markup: keyboard });
    // SJ-4 — remember the confirm card so submit/cancel can seal it in
    // place. Re-fetch before saving: the user may have typed 'cancel' while
    // the summary was building — re-setting the stale local would resurrect
    // the cleared session with a live Confirm button.
    const liveSale = salesFlow.getSession(userId);
    if (liveSale && liveSale.awaitingConfirmation) {
      if (confirmCard && confirmCard.message_id) liveSale.confirmMsgId = confirmCard.message_id;
      sessionStore.set(userId, liveSale);
    } else if (confirmCard && confirmCard.message_id) {
      // Cancelled mid-build — the freshly sent confirm card is orphaned.
      try { await bot.deleteMessage(chatId, confirmCard.message_id); } catch (_) { /* ignore */ }
    }
    return;
  }

  if (session && session.type === 'supply_req_flow' && session.awaitingDocument) {
    let telegramFileId, fileType, mimeType;
    if (msg.photo && msg.photo.length) {
      const largest = msg.photo[msg.photo.length - 1];
      telegramFileId = largest.file_id;
      fileType = 'image';
      mimeType = 'image/jpeg';
    } else if (msg.document) {
      telegramFileId = msg.document.file_id;
      fileType = 'document';
      mimeType = msg.document.mime_type || 'application/pdf';
    } else {
      const nag = await bot.sendMessage(chatId, 'Please send a photo or PDF file of the sales bill.');
      if (nag && nag.message_id) trackAux(userId, nag.message_id); // SJ-4 — swept at submit/cancel
      return;
    }
    session.docFileId = telegramFileId;
    session.docType = fileType;
    session.docMime = mimeType;
    session.awaitingDocument = false;
    sessionStore.set(userId, session);
    await finalizeSupplyRequest(bot, chatId, userId);
    return;
  }

  // PTK-1 — Snap Task note photo.
  if (session && session.type === 'snap_task_flow') {
    const handled = await require('../flows/snapTaskFlow').handleFile(bot, msg);
    if (handled) return;
  }

  // AUD-P1 — the PDF of a store's pictures that ends a warehouse audit: taken
  // only from a person who has that step open or may send an owed PDF.
  {
    const handled = await require('../flows/auditFinalPdfFlow').handleFile(bot, msg);
    if (handled) return;
  }

  await bot.sendMessage(chatId, 'To upload a receipt, first type "Upload receipt" to start the process.\nFor a supply request, tap "Supply Request" from the menu.');
}

// ─── End Receipt Upload Flow ────────────────────────────────────────────────

async function handleMessage(bot, msg) {
  const chatId = msg.chat?.id;
  const userId = String(msg.from?.id || '');
  bot = navGuard.wrap(bot, { chatId, userId }); // NAV-1
  const text = (msg.text || '').trim();

  if (!auth.isAllowed(userId)) {
    // MYP-1 §16 — a LINKED customer/marketer is not staff (isAllowed stays
    // false for them everywhere else, on purpose) but owns exactly one
    // surface: 📦 My Products. Any text they send routes there — no intent
    // parsing, no flows, no capture card.
    try {
      const linked = await require('../services/linkedAccessService').infoFor(userId);
      if (linked) {
        await bot.sendMessage(chatId,
          `👋 Hello${linked.linkName ? ` ${linked.linkName}` : ''}! Tap below to open your collection.`,
          { reply_markup: { inline_keyboard: [[{ text: '🧵 My Collection', callback_data: 'act:my_products' }]] } });
        return;
      }
    } catch (e) {
      try { require('../utils/logger').warn(`linked fence (text): ${e.message}`); } catch (_) {}
    }
    // USR-C2 + IDR-2 (owner, 14-Aug-2026) — every stranger's FIRST contact
    // is captured into PendingUsers and shown to an admin, whatever they
    // typed. It used to be greetings only: someone who opened with a real
    // request ("I want 5 bales of 9037") got a curt rejection and vanished
    // without a trace, which is the exact person the business most wants
    // to know about. The admin card quotes what they said, so a customer
    // is distinguishable from noise at a glance, and the 10/hour global
    // cap still keeps a spammer from flooding the feed.
    try {
      const pendingUserService = require('../services/pendingUserService');
      await pendingUserService.captureStranger(bot, msg);
    } catch (e) {
      try { require('../utils/logger').warn(`captureStranger failed: ${e.message}`); } catch (_) {}
    }
    return;
  }

  await auditLogRepository.append('telegram_message', { chatId, text: text.slice(0, 200) }, userId);

  if (!text) {
    await buildGreetingMenu(bot, chatId, userId);
    return;
  }

  // `/start` · `/menu` · `/home` (the Telegram Menu button sends `/menu`; a
  // group adds `@botname`) are the greeting words with a slash — the menu
  // itself, not a one-button card. `/help` stays the chips card.
  if (GREETINGS.test(text.trim().replace(/^\/(start|menu|home)(?:@\w+)?$/i, '$1'))) {
    // TAG-1 — a typed menu leaves 🏪 Tag a Shop as a tap on any tile does (its Share button goes).
    await require('../flows/shopTagFlow').leaveTile(bot, chatId, userId);
    await buildGreetingMenu(bot, chatId, userId);
    return;
  }

  // MKT-1 — marketer / salesman are strictly view-only. Greetings and the
  // empty-text menu are handled above; ANY other free text is ignored and
  // simply re-shows their single "My Products" tile. They have no
  // text-driven actions (sell, transfer, reports, CRM, samples, etc.), so
  // we short-circuit before every flow/intent handler below.
  {
    const fieldUser = await usersRepository.findByUserId(userId);
    if (fieldUser
      && !config.access.adminIds.includes(userId)
      && fieldRoles.isFieldRole(fieldUser.role)) {
      // PRS-1 — the one typed thing a field role owns: the answers of the
      // 🆕 Add Prospect door they opened from their own tile. Handed straight
      // to that door, so every other typed line stays ignored as before.
      const liveDoor = sessionStore.get(userId);
      if (liveDoor && liveDoor.type === 'add_customer_flow' && liveDoor.prospect
        && await handleAddCustomerFlowText(bot, chatId, userId, text)) return;
      // PAY-1 — "a field-role user can ask to be paid too", and the payment
      // flow's steps are typed (account number, amount, reason). This guard
      // sat in front of them, so a marketer could open 💳 Payments and never
      // finish a request. A line the flow does not take is still ignored.
      if (liveDoor && liveDoor.type === 'payment_flow'
        && await require('../flows/paymentFlow').handleText(bot, chatId, userId, text)) return;
      // TAG-1 — the shop's name a marketer or salesman types at an open 🏪 Tag a Shop step.
      if (liveDoor && liveDoor.type === 'shop_tag_flow'
        && await require('../flows/shopTagFlow').handleText(bot, msg)) return;
      await bot.sendMessage(chatId, '👋 Tap *🧵 My Collection* to see the designs and quantities available in your warehouse.', { parse_mode: 'Markdown' });
      await buildGreetingMenu(bot, chatId, userId);
      return;
    }
  }

  // Stage-1 reject reason / Stage-3 decline reason — these run on a
  // separate pendingReason map inside approvalEvents (not on the
  // shared sessionStore), so we check them BEFORE any other text
  // state handler. handleReasonReply returns true when it consumed
  // the message, false when it wasn't waiting for one.
  if (await approvalEvents.handleReasonReply(bot, msg)) {
    return;
  }

  // Catalog: design-asset upload/edit text steps. Self-contained — handles
  // its own cancel.
  {
    const dapSession = sessionStore.get(userId);
    if (dapSession && dapSession.type === 'design_asset_flow') {
      const handled = await handleDesignAssetTextStep(bot, chatId, userId, text);
      if (handled) return;
    }
  }

  // P5 — Photo Receive: per-row field edits accept free-text input.
  // Only matches when an edit subflow is active (session.editingField
  // is set), so harmless when the flow is in any other step.
  {
    const prSession = sessionStore.get(userId);
    if (prSession && prSession.type === 'photo_receive_flow') {
      const handled = await photoReceiveFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // ARRIVAL-BATCH C1 — Bulk Receive accepts a free-typed container label
  // (e.g. "July26") during its `await_container` step on the preview card.
  {
    const brSession = sessionStore.get(userId);
    if (brSession && brSession.type === 'bulk_receive_flow') {
      const handled = await bulkReceiveFlow.handleText(bot, msg);
      if (handled) return;
    }
    // ST-1 — typing during the Sell Bale customer step = search filter.
    if (brSession && brSession.type === 'sell_bale_flow') {
      const handled = await require('../flows/sellBaleFlow').handleText(bot, msg);
      if (handled) return;
    }
    // CUS-1 Phase E — merge flow search typing.
    if (brSession && brSession.type === 'customer_merge_flow') {
      const handled = await require('../flows/customerMergeFlow').handleText(bot, msg);
      if (handled) return;
    }
    // RMV-1 Phase B — the removal door: a typed search on the pick step, the reason on the reason step.
    if (brSession && brSession.type === 'customer_remove_flow') {
      const handled = await require('../flows/customerRemoveFlow').handleText(bot, msg);
      if (handled) return;
    }
    // PRC-1 — 💵 Payment Received: a typed customer search, then the amount.
    if (brSession && brSession.type === 'payment_received_flow') {
      const handled = await require('../flows/paymentReceivedFlow').handleText(bot, msg);
      if (handled) return;
    }
    // AUD-X1 — extra design numbers typed for the audit count sheet.
    if (brSession && brSession.type === 'wh_audit_flow') {
      const handled = await require('../flows/warehouseAuditFlow').handleText(bot, msg);
      if (handled) return;
    }
    // EDB-1 — the bale number, a typed yards figure, or a header value.
    if (brSession && brSession.type === 'edit_bale_flow') {
      const handled = await require('../flows/editBaleFlow').handleText(bot, msg);
      if (handled) return;
    }
    // CAT-E1 — the typed lines of a catalogue entry (inside its open door only).
    if (brSession && brSession.type === 'catalogue_entry_flow') {
      const handled = await require('../flows/catalogueEntryFlow').handleText(bot, msg);
      if (handled) return;
    }
    // DRV-1 — a typed step of 📥 Photos from Drive (shades, design, folder link).
    if (brSession && brSession.type === 'drive_photos_flow') {
      const handled = await require('../flows/drivePhotosFlow').handleText(bot, msg);
      if (handled) return;
    }
    // TAG-1 — a typed step of 🏪 Tag a Shop (a customer search, a shop's name, a place's name).
    if (brSession && brSession.type === 'shop_tag_flow') {
      const handled = await require('../flows/shopTagFlow').handleText(bot, msg);
      if (handled) return;
    }
    // DSP-1 — the snap flow no longer takes typed input: the dispatcher
    // picks no customer, so there is nothing to type. Customer entry (and
    // ➕ New customer) live on the admin's approval chain now.
  }

  // WH-C1 — standalone Add Warehouse flow accepts the new warehouse
  // name via free-text reply during the `await_name` step.
  {
    const whSession = sessionStore.get(userId);
    if (whSession && whSession.type === 'wh_add_flow') {
      const handled = await warehouseFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // LANDED-COST C1 — Finalize Landed Cost flow accepts free-text input
  // for the USD-cost-per-yard step and the per-charge amount step.
  {
    const lcSession = sessionStore.get(userId);
    if (lcSession && lcSession.type === 'landed_cost_flow') {
      const landedCostFlow = require('../flows/landedCostFlow');
      const handled = await landedCostFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // BR-OPS C1 — daily branch ops (camera-note + opening cash text steps).
  {
    const bopsSession = sessionStore.get(userId);
    if (bopsSession && bopsSession.type === 'daily_branch_ops') {
      const dailyBranchOpsFlow = require('../flows/dailyBranchOpsFlow');
      const handled = await dailyBranchOpsFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // BR-OPS C1 — office expense batch (free-title + amount text steps).
  {
    const ofexSession = sessionStore.get(userId);
    if (ofexSession && ofexSession.type === 'office_expense_flow') {
      const officeExpenseFlow = require('../flows/officeExpenseFlow');
      const handled = await officeExpenseFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // BUNDLE-SALE C1 — Kano poly-colour bundle picker accepts free-text
  // input for smart-pack target yardage, customer search, and rate entry.
  {
    const bsSession = sessionStore.get(userId);
    if (bsSession && bsSession.type === 'bundle_sale_flow') {
      const bundleSaleFlow = require('../flows/bundleSaleFlow');
      const handled = await bundleSaleFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // TRF-7 — dispatcher bale-number search: partial bale numbers typed while
  // the picker's 🔎 step is armed return instant checkbox matches.
  {
    const trfSession = sessionStore.get(userId);
    // TRF-16 adds 'dispatch_date' — a typed departure date navigates the
    // calendar to that month (the tap still commits). TRF-22 adds
    // 'receipt_sendback' — the admin's typed reason for sending a receipt back.
    if (trfSession && trfSession.type === 'transfer_flow'
      && ['dispatch_search', 'dispatch_date', 'receipt_sendback'].includes(trfSession.step)) {
      const handled = await require('../flows/transferFlow').handleText(bot, msg);
      if (handled) return;
    }
  }
  // CNET-1b — contact-network typed steps (add-person + update-details).
  {
    const cnSession = sessionStore.get(userId);
    const cnStep = String((cnSession && cnSession.step) || '');
    if (cnSession && cnSession.type === 'contact_network_flow' && (cnStep.startsWith('add_') || cnStep.startsWith('edit_'))) {
      const handled = await require('../flows/contactNetworkFlow').handleText(bot, msg);
      if (handled) return;
    }
  }

  // PAY-1 — payment flow takes typed input for the contractor name, the
  // account number (twice), the amount, and a decline reason.
  {
    const paySession = sessionStore.get(userId);
    if (paySession && paySession.type === 'payment_flow') {
      const handled = await require('../flows/paymentFlow').handleText(bot, chatId, userId, text);
      if (handled) return;
    }
  }

  // RET-4 — typed customer search, the 'other' condition note, and a typed
  // date (which only highlights the calendar; the tap stays the commit).
  {
    const rnSession = sessionStore.get(userId);
    if (rnSession && rnSession.type === 'return_flow') {
      const handled = await require('../flows/returnFlow').handleText(bot, msg);
      if (handled) return;
    }
    // RET-5 — ➕ Add more line, the condition note, a typed date.
    if (rnSession && rnSession.type === 'return_bundle_flow') {
      const handled = await require('../flows/returnBundleFlow').handleText(bot, msg);
      if (handled) return;
    }
  }

  // USR-C3 — Add Employee flow accepts free-text input for telegram_id,
  // name, and new-department steps.
  {
    const userAddSession = sessionStore.get(userId);
    if (userAddSession && userAddSession.type === 'user_add_flow') {
      const userAddFlow = require('../flows/userAddFlow');
      const handled = await userAddFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // ATT-C2 — Attendance Admin hub accepts text input only on HH:MM,
  // timezone, and new-location steps. handleText returns false unless
  // an await_* step is active.
  {
    const atdAdmSession = sessionStore.get(userId);
    if (atdAdmSession && atdAdmSession.type === 'attendance_admin_flow') {
      const attendanceAdminFlow = require('../flows/attendanceAdminFlow');
      const handled = await attendanceAdminFlow.handleText(bot, msg);
      if (handled) return;
    }
  }

  // Catalog: search design photo — free-text design number lookup.
  {
    const dasSession = sessionStore.get(userId);
    if (dasSession && dasSession.type === 'catalog_search_flow') {
      const handled = await handleCatalogSearchTextStep(bot, chatId, userId, text);
      if (handled) return;
    }
  }

  // Physical catalog flows: supply, loan, return, register marketer.
  {
    const cfSession = sessionStore.get(userId);
    if (cfSession && ['catalog_supply_flow', 'catalog_loan_flow', 'catalog_return_flow', 'marketer_reg_flow'].includes(cfSession.type)) {
      const handled = await catalogFlows.handleCatalogFlowTextStep(bot, chatId, userId, text);
      if (handled) return;
    }
  }

  // Manage catalog stock (admin): add/set quantity text input.
  {
    const cmsSession = sessionStore.get(userId);
    if (cmsSession && ['cms_add_flow', 'cms_setqt_flow'].includes(cmsSession.type)) {
      const handled = await catalogFlows.handleCmsTextStep(bot, chatId, userId, text);
      if (handled) return;
    }
  }

  // Task assign flow: title / description text input.
  {
    const tskSession = sessionStore.get(userId);
    if (tskSession && tskSession.type === 'task_assign_flow') {
      const handled = await taskFlow.handleTextStep(bot, msg);
      if (handled) return;
    }
    // PTK-1 — Snap Task: typed task at the arm step, title/details edits.
    if (tskSession && tskSession.type === 'snap_task_flow') {
      const handled = await require('../flows/snapTaskFlow').handleTextStep(bot, msg);
      if (handled) return;
    }
  }

  // TCSI-2: strict Add-stock flow — typed new-warehouse name, or
  // reminders during awaiting-file / conflict-blocked stages.
  {
    const ascSession = sessionStore.get(userId);
    if (ascSession && typeof ascSession.type === 'string' && ascSession.type.startsWith('add_stock:')) {
      const addStockFlow = require('../flows/addStockFlow');
      const handled = await addStockFlow.handleTextMessage({ bot, chatId, userId, text, session: ascSession });
      if (handled) return;
    }
  }

  // P2 — Goods Receipt Note flow: warehouse-name / supplier-name / bales /
  // yards-custom text input.
  {
    const grnSession = sessionStore.get(userId);
    if (grnSession && grnSession.type === 'grn_flow') {
      const handled = await goodsReceiptFlow.handleTextStep(bot, msg);
      if (handled) return;
    }
  }

  // P4 — Procurement PO new-flow: supplier/design/shade/qty/date text input.
  {
    const poSession = sessionStore.get(userId);
    if (poSession && poSession.type === 'po_new_flow') {
      const handled = await procurementPlanView.handleTextStep(bot, msg);
      if (handled) return;
    }
  }

  // Orphan-flow detection: if the user just posted a reply that *looks* like
  // it was meant for a recently expired flow (e.g. comma-separated shade
  // names while the design_asset_flow session timed out), send a clear
  // "session expired — please restart" message instead of letting the AI
  // intent parser hallucinate a clarification.
  {
    const hint = sessionStore.getLastSessionHint(userId);
    if (hint && hint.type === 'design_asset_flow') {
      const looksLikeFlowReply =
        (hint.step === 'shade_names' && (text.includes(',') || /^skip$/i.test(text))) ||
        (hint.step === 'design_typing' && text.length > 0 && text.length <= 30) ||
        (hint.step === 'edit_names' && text.includes(','));
      if (looksLikeFlowReply) {
        sessionStore.clearLastSessionHint(userId);
        await bot.sendMessage(chatId,
          '⏳ Your *Upload Product Photo* session expired before this reply arrived.\n\nPlease restart from 📷 *Catalog → Upload Product Photo* — your input was not lost, just not connected to a live flow.',
          { parse_mode: 'Markdown' });
        return;
      }
    }
  }

  if (text.toLowerCase() === 'cancel') {
    const s = sessionStore.get(userId);
    if (s && (s.type === 'supply_req_flow' || s.type === 'adm_flow')) {
      if (s.type === 'supply_req_flow') {
        await clearDesignPreview(bot, chatId, userId);
      }
      await disposeAux(bot, chatId, userId); // SJ-4 — before the session goes
      sessionStore.clear(userId);
      await bot.sendMessage(chatId, '❌ Cancelled.');
      return;
    }
  }

  const srfSession = sessionStore.get(userId);
  if (srfSession && srfSession.type === 'supply_req_flow') {
    if (srfSession.awaitingDocument) {
      const nag = await bot.sendMessage(chatId, '📎 Please send a *photo* or *PDF* of the sales bill, or tap *Skip*.', { parse_mode: 'Markdown' });
      if (nag && nag.message_id) trackAux(userId, nag.message_id); // SJ-4
      return;
    }
    if (srfSession.step === 'custom_quantity') {
      const qty = parseInt(text.trim());
      if (isNaN(qty) || qty < 1) {
        const warn = // CART-PEEK — a re-prompt is still a quantity being chosen; plain text.
        await bot.sendMessage(chatId, `⚠️ Enter a valid number (minimum 1).${cartPeek(srfSession, { markdown: false })}`);
        if (warn && warn.message_id) trackAux(userId, warn.message_id); // SJ-4
        return;
      }
      if (qty > srfSession.currentAvailPkgs) {
        const lbl = await productTypesRepo.getLabels(srfSession.productType || 'fabric');
        const cPlural = productTypesRepo.pluralize(lbl.container_label, srfSession.currentAvailPkgs).toLowerCase();
        const warn = await bot.sendMessage(chatId, `⚠️ Only ${srfSession.currentAvailPkgs} ${cPlural} available. Enter a lower number.${cartPeek(srfSession, { markdown: false })}`);
        if (warn && warn.message_id) trackAux(userId, warn.message_id); // SJ-4
        return;
      }
      addToCart(srfSession, srfSession.currentDesign, srfSession.currentShade, qty);
      sessionStore.set(userId, srfSession);
      await detachShadePhotoAfterQuantity(bot, chatId, userId, qty); // SHP-1
      await showCartSummary(bot, chatId, userId);
      return;
    }
    if (srfSession.step === 'new_srf_customer_name') {
      // CUS-1 — this step used to CREATE a customer from typed text; it is
      // now search-only (a stale session may still sit here — degrade
      // gracefully). Alias-aware: an old spelling finds the real customer.
      const picked = await resolveCustomerTyped(bot, chatId, userId, srfSession, text);
      if (!picked.ok) return;
      srfSession.customer = picked.customer.name;
      srfSession.customerId = picked.customer.customer_id;
      srfSession.step = 'salesperson';
      sessionStore.set(userId, srfSession);
      await showSupplySalespersonPicker(bot, chatId, userId, false);
      return;
    }
  }
  if (srfSession && srfSession.type === 'adm_flow') {
    const handled = await handleAdminFlowText(bot, chatId, userId, text, srfSession);
    if (handled) return;
  }

  // WAU-3 — stateless offline audit batch ("AUDIT <warehouse>" + count
  // lines). Session-free by design: the message may arrive hours after the
  // count, when Telegram's outbox flushes and any session is long dead.
  if (/^AUDIT\s+/i.test(text)) {
    const warehouseAuditFlow = require('../flows/warehouseAuditFlow');
    const handled = await warehouseAuditFlow.handleBatchText(bot, msg);
    if (handled) return;
  }

  if (/^\/revert_package[s]?\s/i.test(text)) {
    if (!config.access.adminIds.includes(userId)) {
      await bot.sendMessage(chatId, 'Only admin can revert Bales.');
      return;
    }
    // RET-2 — this is a CORRECTION of a mis-entered sale, not a customer
    // return: it takes no approval, so it must never reach the Supply
    // Ledger's credit side (which is approved returns only). An optional
    // trailing `@<warehouse>` pins the revert to one store — without it a
    // printed number re-used across arrivals (BUSINESS_RULES §5) is flipped
    // in EVERY store, so the reply names the store and the buyer each bale
    // was taken from.
    let revertArg = text.replace(/^\/revert_package[s]?\s+/i, '');
    let revertWh = '';
    const revertAt = revertArg.match(/@\s*([^@]+)$/);
    if (revertAt) { revertWh = revertAt[1].trim(); revertArg = revertArg.slice(0, revertAt.index); }
    const pkgNos = revertArg.split(/[\s,]+/).filter(Boolean);
    if (!pkgNos.length) {
      await bot.sendMessage(chatId, 'Usage: /revert_packages 6422 6423 6424 ...\nOptional store scope: /revert_packages 6422 @Kano office');
      return;
    }
    let restored = 0;
    const results = [];
    const uniq = (vals) => [...new Set(vals.map((v) => String(v || '').trim()).filter(Boolean))].join(', ');
    for (const p of pkgNos) {
      try {
        const reverted = await require('../services/stockEngine').returnPackage(p,
          { warehouse: revertWh || undefined }, { event: 'correction', adminId: userId });
        restored += reverted.length;
        if (!reverted.length) {
          results.push(`⚠️ ${p}: no sold thans${revertWh ? ` in ${revertWh}` : ''}`);
          continue;
        }
        const where = uniq(reverted.map((t) => t.warehouse));
        const whom = uniq(reverted.map((t) => t.soldToPrior));
        results.push(`✅ ${p}: ${reverted.length} thans restored${where ? ` @ ${where}` : ''}${whom ? ` — was sold to ${whom}` : ''}`);
      } catch (e) {
        results.push(`⚠️ ${p}: ${e.message}`);
      }
    }
    try {
      await auditLogRepository.append('revert_packages',
        { packages: pkgNos, warehouse: revertWh, thans: restored, as: 'correction' }, userId);
    } catch (_) { /* the flip already happened; a failed audit row must not undo it */ }
    await bot.sendMessage(chatId, `📦 *Revert Bales* — correction, not a customer return\n\n${results.join('\n')}\n\nTotal: ${restored} thans restored to available.`, { parse_mode: 'Markdown' });
    return;
  }

  const ledgerCommands = require('../commands/ledgerCommands');
  if (text.startsWith('/ledger ')) {
    try {
      await ledgerCommands.handleLedger(bot, chatId, userId, text.replace(/^\/ledger\s+/i, '').trim());
    } catch (e) {
      await bot.sendMessage(chatId, `Ledger error: ${e.message || 'Unknown error'}`);
    }
    return;
  }
  if (text.startsWith('/balance ')) {
    try {
      await ledgerCommands.handleBalance(bot, chatId, userId, text.replace(/^\/balance\s+/i, '').trim());
    } catch (e) {
      await bot.sendMessage(chatId, `Balance error: ${e.message || 'Unknown error'}`);
    }
    return;
  }
  if (text.startsWith('/payment ')) {
    try {
      await ledgerCommands.handlePayment(bot, chatId, userId, text.replace(/^\/payment\s+/i, '').trim());
    } catch (e) {
      await bot.sendMessage(chatId, `Payment error: ${e.message || 'Unknown error'}`);
    }
    return;
  }
  if (text.startsWith('/addledgercustomer ')) {
    try {
      await ledgerCommands.handleAddLedgerCustomer(bot, chatId, userId, text.replace(/^\/addledgercustomer\s+/i, '').trim());
    } catch (e) {
      await bot.sendMessage(chatId, `Add customer error: ${e.message || 'Unknown error'}`);
    }
    return;
  }

  if (config.access.adminIds.includes(userId)) {
    const handled = await approvalEvents.handleEnrichmentMessage(bot, chatId, userId, text);
    if (handled) return;
  }

  const orderFlowHandled = await handleOrderFlowText(bot, chatId, userId, text);
  if (orderFlowHandled) return;

  const sampleFlowHandled = await handleSampleFlowText(bot, chatId, userId, text);
  if (sampleFlowHandled) return;

  const addCustFlowHandled = await handleAddCustomerFlowText(bot, chatId, userId, text);
  if (addCustFlowHandled) return;

  const addBankFlowHandled = await handleAddBankFlowText(bot, chatId, userId, text);
  if (addBankFlowHandled) return;

  const addNoteFlowHandled = await handleAddNoteFlowText(bot, chatId, userId, text);
  if (addNoteFlowHandled) return;

  const updatePriceFlowHandled = await handleUpdatePriceFlowText(bot, chatId, userId, text);
  if (updatePriceFlowHandled) return;

  const receiptFlowHandled = await handleReceiptFlowText(bot, chatId, userId, text);
  if (receiptFlowHandled) return;

  if (text.toLowerCase() === '/create_order' || text.toLowerCase() === 'create order') {
    if (!config.access.adminIds.includes(userId)) {
      await bot.sendMessage(chatId, 'Only admin can create orders.');
      return;
    }
    await startOrderFlow(bot, chatId, userId);
    return;
  }

  // P4 — /setlowstock N  (admin-only) — tunes the low-stock alert
  // threshold used by the Procurement Plan view. Persisted to Settings
  // so all flows see it immediately.
  if (/^\/setlowstock\b/i.test(text.trim())) {
    if (!config.access.adminIds.includes(userId)) {
      await bot.sendMessage(chatId, 'Admin only.');
      return;
    }
    const m = text.trim().match(/^\/setlowstock\s+(\d+)\s*$/i);
    if (!m) {
      await bot.sendMessage(chatId, 'Usage: `/setlowstock N` — e.g. `/setlowstock 5`', { parse_mode: 'Markdown' });
      return;
    }
    const n = parseInt(m[1], 10);
    if (!Number.isFinite(n) || n < 0) {
      await bot.sendMessage(chatId, 'N must be a non-negative integer.');
      return;
    }
    try {
      const settingsRepo = require('../repositories/settingsRepository');
      await settingsRepo.set('LOW_STOCK_THRESHOLD', String(n));
      await bot.sendMessage(chatId, `✅ Low-stock threshold set to *${n}* bales.`, { parse_mode: 'Markdown' });
    } catch (e) {
      await bot.sendMessage(chatId, `❌ Failed to save: ${e.message}`);
    }
    return;
  }

  // P2.5 — /bulkformat returns a copy-pasteable CSV template for the
  // Bulk Receive Goods flow. Open to anyone with bot access so Abdul can
  // reference the format on his phone without having to remember it.
  if (/^\/bulkformat\b/i.test(text.trim())) {
    await bulkReceiveFlow.sendTemplate(bot, chatId);
    return;
  }

  const activeSession = salesFlow.getSession(userId);
  if (activeSession) {
    const handled = await handleSaleSession(bot, chatId, msg, userId, text, activeSession);
    if (handled) return;
  }

  // SELL-T3 (owner-confirmed 09-Aug-2026) — the than-list shorthand is
  // parsed LOCALLY, before the AI round trip: "sell 1100/1, 1091/1 kano".
  // Deterministic, free, and it still works when the provider is down —
  // which matters because this is Abdul's fastest daily path in Kano.
  {
    const { looksLikeThanList, parseThanList } = require('../utils/thanListParser');
    if (looksLikeThanList(text)) {
      const parsed = parseThanList(text);
      if (parsed.items.length) {
        const shown = await require('../flows/bundleSaleFlow')
          .startWithThans(bot, chatId, userId, parsed);
        if (shown) return;
      }
    }
  }
  // RET-5 (owner's Go, 20-Oct-2026) — "Return 771, 779, 6189/5": the same
  // grammar, parsed locally, opens the multi-bale return review card. A
  // bare-only line qualifies too (R4 — every typed return goes through it).
  {
    const { looksLikeReturnList, parseThanList, isReturnLine } = require('../utils/thanListParser');
    if (looksLikeReturnList(text)) {
      const parsed = parseThanList(text);
      if (parsed.items.length) {
        const shown = await require('../flows/returnBundleFlow').startWithLine(bot, chatId, userId, parsed);
        if (shown) return;
      }
    }
    // RET-7 (owner, 20-Nov-2026: "close all other door of this script … a
    // single window") — any other message that opens with Return gets the
    // ONE line back, in every AI mode. Nothing is read out of its words.
    if (isReturnLine(text)) {
      await require('../flows/returnBundleFlow').sendFormatCard(bot, chatId, userId, text);
      return;
    }
  }
  // TRF-23 (owner's Go, 31-Oct-2026) — "Transfer 832, 1186, 786 to kano":
  // the typed transfer line is read LOCALLY like the sell and return lines,
  // so it opens the preload card with no AI round trip and keeps working
  // when the provider is down (31-Oct: four tries bounced as "Need more
  // info" because this was the one typed door still depending on OpenAI).
  {
    const { looksLikeTransferLine } = require('../utils/thanListParser');
    if (looksLikeTransferLine(text)) {
      const shown = await require('../flows/transferFlow').startFromText(bot, chatId, userId, text);
      if (shown) return;
    }
  }

  // CUS-4 (owner's Go, 17-Nov-2026) — a typed customer line: the name, the
  // phone number and the town on separate lines or between commas, with or
  // without `Customer` in front. Read LOCALLY; the phone number is the
  // signal, so a message without one is never taken for a person. It only
  // opens the ➕ Add Contact confirm card filled in — Submit and the
  // admin's approval are unchanged.
  {
    const parsedCustomer = require('../utils/customerLineParser').parseCustomerLine(text);
    if (parsedCustomer) {
      const shown = await startAddCustomerFromLine(bot, chatId, userId, parsedCustomer);
      if (shown) return;
    }
  }

  // TXT-1 (owner, 01-Nov-2026) — the AI never reads a typed sentence for the
  // sheet. Settings AI_TEXT_PARSER: 0 (default) = the local script lines
  // above or the chips card, OpenAI is never called; `reads` = the AI may
  // answer a question but an action that would change the sheet is refused
  // with the same card; 1 = the old behaviour.
  const typedRouter = require('../utils/typedRouter');
  // TXT-2 (owner, 03-Nov-2026: "Yes is asking for bale card") — a bale
  // number with nothing but bale-query words around it ("Bale details of
  // 1111", "Details for package 1112", "1112") is read locally and lands on
  // the package_detail branch below — no AI, in every mode.
  // TXT-3 (owner's final go, 04-Nov-2026) — the whole script: a known first
  // word is read deterministically and lands on its branch below; a known
  // verb with a bad body gets ITS line back; `help` / `/help` the chips card.
  let localIntent = typedRouter.localReadIntent(text) || typedRouter.localIntent(text);
  const aiMode = await typedRouter.mode();
  // In `reads` / `1` the switch promises the old behaviour, so only the
  // script's READ lines (and the bale card) stay local there; its hints,
  // one-button doors and write verbs yield to the AI's richer parse.
  if (localIntent && aiMode !== '0') {
    const a = localIntent.action;
    if (a === '__hint__' || a === '__tile__' || (a !== '__help__' && !typedRouter.isRead(a))) localIntent = null;
  }
  if (localIntent && localIntent.action === '__help__') {
    usageTracker.track({ userId, surface: 'nlp', feature: 'help', event: 'nlp_help', meta: {} });
    await typedRouter.sendChipsCard(bot, chatId);
    return;
  }
  if (localIntent && localIntent.action === '__hint__') {
    usageTracker.track({ userId, surface: 'nlp', feature: localIntent.verb, event: 'nlp_hint', meta: { head: text.slice(0, 40) } });
    await typedRouter.sendHintCard(bot, chatId, localIntent);
    return;
  }
  if (localIntent && localIntent.action === '__tile__') {
    usageTracker.track({ userId, surface: 'nlp', feature: localIntent.callback, event: 'nlp_tile', meta: {} });
    await bot.sendMessage(chatId, localIntent.text, {
      reply_markup: { inline_keyboard: [[{ text: localIntent.label, callback_data: localIntent.callback }]] },
    });
    return;
  }
  if (!localIntent && aiMode === '0') {
    // `head` = the first 40 characters, so the owner can see what staff typed
    // that the script does not know yet (the feedback loop for new verbs).
    usageTracker.track({ userId, surface: 'nlp', feature: 'chips_card', event: 'nlp_off', meta: { head: text.slice(0, 40) } });
    await typedRouter.sendChipsCard(bot, chatId);
    return;
  }
  // P3 — userId enables the per-user OpenAI rate limit inside the parser.
  const intent = localIntent || await intentParser.parse(text, userId);
  // ANL-1 — typed-command usage (surface=nlp); no-op until analytics enabled.
  usageTracker.track({ userId, surface: 'nlp', feature: (intent && intent.action) || 'unknown', event: 'nlp_intent', meta: { confidence: intent && intent.confidence, local: !!localIntent } });
  if (aiMode === 'reads' && (intent.fallback || !typedRouter.isRead(intent.action))) {
    // TXT-2 — in `reads` mode an UNANSWERED AI call (the offline fallback)
    // gets the chips card as well: "Need more info" was a dead end with no
    // button (owner's screenshot, 03-Nov-2026).
    await typedRouter.sendChipsCard(bot, chatId, intent.fallback ? {} : { blockedWrite: intent.action });
    return;
  }

  // TCSI-2: 'add' starts a tappable wizard that collects every detail
  // itself (warehouse, then CSV). Bypass the clarification gate so the
  // wizard runs even when the parser is unsure about the params.
  if (intent.confidence < 0.75 && intent.clarification && intent.action !== 'add') {
    await bot.sendMessage(chatId, `Need more info: ${intent.clarification}`);
    return;
  }

  try {
    switch (intent.action) {

      case 'check': {
        const filters = {};
        if (intent.design) filters.design = intent.design;
        if (intent.shade) filters.shade = intent.shade;
        if (intent.warehouse) filters.warehouse = intent.warehouse;
        if (intent.packageNo) filters.packageNo = intent.packageNo;
        const stock = await inventoryService.checkStock(filters);
        const label = [
          intent.design ? `Design: ${intent.design}` : null,
          intent.shade ? `Shade: ${intent.shade}` : null,
          intent.warehouse ? `Warehouse: ${intent.warehouse}` : null,
        ].filter(Boolean).join(', ') || 'All stock';
        let reply = `📦 *${label}*\n`;
        if (intent.design && pricingService.canSeeSalePrice(userId)) {
          const allInv = await inventoryRepository.getAll();
          reply += fmtSellingHeaderLine(pricingService.resolveSalePrice(allInv, intent.design));
        }
        const stockLabels = await productTypesRepo.getLabels('fabric');
        reply += `Available: ${stock.totalPackages} ${productTypesRepo.pluralize(stockLabels.container_label, stock.totalPackages).toLowerCase()} (${stock.totalThans} ${productTypesRepo.pluralize(stockLabels.subunit_label, stock.totalThans).toLowerCase()}), ${fmtQty(stock.totalYards)} ${stockLabels.measure_unit}\n`;
        if (stock.totalThans === 0) reply += '⚠️ No available stock matching these filters.';
        await sendLong(bot, chatId, reply, { parse_mode: 'Markdown' });
        return;
      }

      case 'list_packages': {
        if (!intent.design) {
          await bot.sendMessage(chatId, 'Which design? e.g. "Show Bales for design 44200"');
          return;
        }
        await sendListPackagesReport(bot, chatId, intent.design, intent.shade || null);
        return;
      }

      case 'package_detail': {
        if (!intent.packageNo) {
          await bot.sendMessage(chatId, 'Which package? e.g. "Details of Bale 5801"');
          return;
        }
        const summary = await inventoryService.getPackageSummary(intent.packageNo);
        if (!summary) {
          await bot.sendMessage(chatId, `Bale ${intent.packageNo} not found.`);
          return;
        }
        let reply = `📦 *Bale ${summary.packageNo}*\n`;
        // DCAT-1: category label rides along with the design number.
        const pkgCat = await designCategoriesRepo.categoryOf(summary.design);
        reply += `Design: ${summary.design}${pkgCat ? ` · ${pkgCat}` : ''} | Shade: ${summary.shade}\n`;
        // BCD-1 — a bale in one store reads as before; a bale whose thans sit
        // in two stores, or on the road, names each than's place.
        const places = baleCardPlaces.of(summary.thans);
        reply += places.split
          ? `Indent: ${summary.indent}\nStores: ${places.line}\n`
          : `Indent: ${summary.indent} | Warehouse: ${summary.warehouse}\n`;
        if (pricingService.canSeeSalePrice(userId)) {
          reply += `Price: ${money.saleRate(summary.pricePerYard)}\n\n`;
        }
        reply += `Thans (${summary.availableThans}/${summary.totalThans} available):\n`;
        summary.thans.forEach((t) => {
          const icon = places.iconOf(t);
          const sold = t.soldTo ? ` → ${t.soldTo} (${fmtDate(t.soldDate)})` : '';
          reply += `${icon} Than ${t.thanNo}: ${fmtQty(t.yards)} yds${sold}${places.tailOf(t)}\n`;
        });
        const onRoad = places.roadThans ? ` | On the road: ${places.roadThans} thans, ${fmtQty(places.roadYards)} yds` : '';
        reply += `\n*Available: ${summary.availableThans} thans, ${fmtQty(summary.availableYards)} yds | Sold: ${summary.soldThans} thans, ${fmtQty(summary.soldYards)} yds${onRoad}*`;
        await sendLong(bot, chatId, reply, { parse_mode: 'Markdown' });
        return;
      }

      case 'sell_than': {
        if (!intent.packageNo) { await bot.sendMessage(chatId, 'Which package? e.g. "Sell than 3 from Bale 5801 to Ibrahim"'); return; }
        if (!intent.thanNo) { await bot.sendMessage(chatId, 'Which than number?'); return; }
        const items = [{ type: 'than', packageNo: intent.packageNo, thanNo: intent.thanNo }];
        await startSaleFlow(bot, chatId, msg, userId, 'sell_than', items, intent);
        return;
      }

      case 'sell_package': {
        if (!intent.packageNo) { await bot.sendMessage(chatId, 'Which package? e.g. "Sell Bale 5801 to Adamu"'); return; }
        const items = [{ type: 'package', packageNo: intent.packageNo }];
        await startSaleFlow(bot, chatId, msg, userId, 'sell_package', items, intent);
        return;
      }

      case 'sell_batch': {
        if (!intent.packageNos || !intent.packageNos.length) { await bot.sendMessage(chatId, 'Which Bales? e.g. "Sell Bales 5801, 5802, 5803 to Ibrahim"'); return; }
        const items = intent.packageNos.map((p) => ({ type: 'package', packageNo: p }));
        await startSaleFlow(bot, chatId, msg, userId, 'sell_batch', items, intent);
        return;
      }

      case 'sell_mixed': {
        if (!intent.thanItems || !intent.thanItems.length) { await bot.sendMessage(chatId, 'Which thans? e.g. "Sell than 1 from 5801, than 2 from 5804 to Customer"'); return; }
        // SELL-T3 — the long sentence lands on the SAME preload review as
        // the shorthand. Before this, sell_mixed fell through to the
        // generic "use Sell Bale" redirect and the typed list was lost.
        const byBale = new Map();
        for (const t of intent.thanItems) {
          if (!t || !t.packageNo) continue;
          const k = String(t.packageNo);
          if (!byBale.has(k)) byBale.set(k, { packageNo: k, thans: [] });
          if (t.thanNo != null && t.thanNo !== '') byBale.get(k).thans.push(Number(t.thanNo));
        }
        const shown = await require('../flows/bundleSaleFlow').startWithThans(bot, chatId, userId, {
          items: [...byBale.values()].map((b) => (b.thans.length ? b : { packageNo: b.packageNo })),
          warehouseHint: intent.warehouse || '',
        });
        if (shown) return;
        const mixedItems = intent.thanItems.map((t) => ({ type: 'than', packageNo: t.packageNo, thanNo: t.thanNo }));
        await startSaleFlow(bot, chatId, msg, userId, 'sell_mixed', mixedItems, intent);
        return;
      }

      case 'return_than': {
        if (!intent.packageNo) { await bot.sendMessage(chatId, 'Which package? e.g. "Return than 2 from Bale 5801"'); return; }
        if (!intent.thanNo) { await bot.sendMessage(chatId, 'Which than number?'); return; }
        // RET-5 (R4) — the old one-than line opens the multi-bale review
        // card, so every typed return carries a date, condition and photo.
        await require('../flows/returnBundleFlow').startWithLine(bot, chatId, userId, {
          items: [{ packageNo: String(intent.packageNo), thans: [Number(intent.thanNo)] }],
          bad: [], ignoredCustomer: intent.customer || '',
        });
        return;
      }

      case 'return_package': {
        if (!intent.packageNo) { await bot.sendMessage(chatId, 'Which Bale? e.g. "Return Bale 5801"'); return; }
        // RET-5 (R4) — as above: the whole bale, every than still sold.
        await require('../flows/returnBundleFlow').startWithLine(bot, chatId, userId, {
          items: [{ packageNo: String(intent.packageNo) }],
          bad: [], ignoredCustomer: intent.customer || '',
        });
        return;
      }

      case 'update_price': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Only admin can update prices.');
          return;
        }
        if (!intent.price) { await bot.sendMessage(chatId, 'What is the new price per yard? e.g. "Update price of 44200 Shade 3 to 1500"'); return; }
        if (!intent.design) { await bot.sendMessage(chatId, 'Which design? e.g. "Update price of 44200 Shade 3 to 1500"'); return; }
        const filters = {};
        filters.design = intent.design;
        if (intent.shade) filters.shade = intent.shade;
        if (intent.packageNo) filters.packageNo = intent.packageNo;
        if (intent.warehouse) filters.warehouse = intent.warehouse;
        const label = `${filters.design}${filters.shade ? ' Shade ' + filters.shade : ''}${filters.packageNo ? ' Bale ' + filters.packageNo : ''}${filters.warehouse ? ' at ' + filters.warehouse : ''}`;
        // APU-1 3.4: solo-admin auto-approve is decided BEFORE queueing —
        // the old order appended the queue row first, so the auto-approve
        // path left a forever-pending (re-approvable) orphan in the queue.
        const otherAdmins = config.access.adminIds.filter((id) => id !== userId);
        if (!otherAdmins.length) {
          const priceResult = await inventoryService.updatePrice(filters, intent.price, userId);
          if (priceResult.status === 'completed') {
            await bot.sendMessage(chatId, `✅ Updated price for ${priceResult.label}: ${money.saleRate(priceResult.newPrice)} (${priceResult.updated} rows). (Only 1 admin configured — auto-approved)`);
          } else {
            await bot.sendMessage(chatId, priceResult.message || 'Could not update price.');
          }
          return;
        }
        const requestId = genId();
        // APG-1 — raised through the gate: a double tap is one request.
        const raised = await require('../services/approvalGate').raise({
          requestId, fresh: true, audit: false, userId: userId,
          actionJSON: { action: 'update_price', filters, price: intent.price },
          riskReason: '2nd admin approval required for price update',
        });
        if (!raised.created) return;
        await auditLogRepository.append('approval_queued', { requestId, reason: 'price_update_approval' }, userId);
        const userLabel = await getRequesterDisplayName(userId, msg);
        const summary = `Price Update Request\n${label}\nNew price: ${money.saleRate(intent.price)}`;
        await approvalEvents.notifyAdminsApprovalRequest(bot, requestId, userLabel, summary, '2nd admin approval required', userId);
        await bot.sendMessage(chatId, `⏳ Price update for ${label} to ${money.saleRate(intent.price)} submitted for 2nd admin approval.\nRef: ${shortRequestRef(requestId)}`);
        return;
      }

      case 'transfer_than':
      case 'transfer_package':
      case 'transfer_batch': {
        // TRF-5 — legacy instant transfers retired: no dispatcher/receiver
        // chain, no in-transit stage, no photos. Typed requests are still
        // recognised but redirect into the staged Transfer Stock flow.
        // TRF-8b — typed bale NUMBERS preload the Transfer Stock cart
        // (mirror of SELL-T1); the redirect card below remains only for
        // messages with no readable numbers.
        const transferFlow = require('../flows/transferFlow');
        if (await transferFlow.startFromText(bot, chatId, userId, msg.text || '')) return;
        await bot.sendMessage(chatId,
          '🚚 Warehouse transfers now go through *Transfer Stock* — the staged flow where the dispatcher logs the actual bales and the receiver confirms arrival.', {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: [
              [{ text: '🚚 Open Transfer Stock', callback_data: 'act:transfer_stock' }],
            ] },
          });
        return;
      }

      case 'add': {
        const addStockFlow = require('../flows/addStockFlow');
        await addStockFlow.start({ bot, chatId, userId });
        return;
      }

      case 'analyze': {
        const summary = await analytics.getAnalysisSummary(intent.design, intent.shade);
        await sendLong(bot, chatId, summary, { parse_mode: 'Markdown' });
        return;
      }

      case 'report_stock': {
        await sendLong(bot, chatId, await queryEngine.stockSummary(userId), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_valuation': {
        await sendLong(bot, chatId, await queryEngine.stockValuation(), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_sales': {
        const period = intent.salesDate || 'all';
        await sendLong(bot, chatId, await queryEngine.salesReport(period), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_customers': {
        await sendLong(bot, chatId, await queryEngine.customerReport(), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_warehouses': {
        await sendLong(bot, chatId, await queryEngine.warehouseSummary(), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_fast_moving': {
        await sendLong(bot, chatId, await queryEngine.fastMovingReport(), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_dead_stock': {
        await sendLong(bot, chatId, await queryEngine.deadStockReport(), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_indents': {
        await sendLong(bot, chatId, await queryEngine.indentStatus(intent.design), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_low_stock': {
        await sendLong(bot, chatId, await queryEngine.lowStockAlert(), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_aging': {
        await sendLong(bot, chatId, await queryEngine.agingStock(), { parse_mode: 'Markdown' });
        return;
      }
      case 'report_supply_by_design': {
        if (!intent.design || !String(intent.design).trim()) {
          await bot.sendMessage(chatId, 'Please specify a design, e.g. "Supply to customers for design 44200".');
          return;
        }
        const supplyReport = await queryEngine.supplyByCustomerByDesign(intent.design);
        await sendLong(bot, chatId, supplyReport, { parse_mode: 'Markdown' });
        return;
      }
      case 'report_sold': {
        // The sold report carries a Value line for every store — the same
        // gate as the 📊 Sales Report tile (typed `Report sales` had none).
        if (!config.access.adminIds.includes(userId)) { await bot.sendMessage(chatId, 'Admin only.'); return; }
        const soldReportText = await queryEngine.soldReport(intent.warehouse, intent.customer, intent.salesDate || 'all');
        await sendLong(bot, chatId, soldReportText, { parse_mode: 'Markdown' });
        return;
      }
      case 'ask_data': {
        await bot.sendMessage(chatId, '🔍 Analyzing your data...');
        const answer = await queryEngine.freeFormQuery(text);
        await sendLong(bot, chatId, answer);
        return;
      }

      case 'add_customer': {
        // CUS-1 — typed customer creation is closed (owner, 29-Jul). One
        // door: the CRM flow, where the entry is deliberate and gated.
        // CON-1 — that door is now ➕ Add Contact, which asks the kind
        // first; a typed "add customer …" therefore lands in the same
        // flow and never produces a bare `add_customer` request.
        await bot.sendMessage(chatId,
          '➕ Adding a person is tap-only now — open 👥 CRM → ➕ Add Contact and pick 🛒 Customer on the first step.',
          { reply_markup: { inline_keyboard: [[{ text: '➕ Add Contact', callback_data: 'act:add_customer' }]] } });
        return;
      }

      case 'check_customer': {
        if (!intent.customer) { await bot.sendMessage(chatId, 'Which customer? e.g. "Show customer Ibrahim"'); return; }
        const cust = await crmService.getCustomer(intent.customer);
        if (!cust) { await bot.sendMessage(chatId, `Customer "${intent.customer}" not found.`); return; }
        let r = `👤 *${cust.name}* (${cust.customer_id})\n`;
        r += `Category: ${cust.category} | Status: ${cust.status}\n`;
        if (cust.phone) r += `Phone: ${cust.phone}\n`;
        if (cust.address) r += `Address: ${cust.address}\n`;
        // FIN-V2 (owner, 07-Oct-2026) — customer money is for admins only:
        // anyone else gets the same card without its two money lines.
        const custMoney = auth.isAdmin(userId);
        if (custMoney) {
          r += `Credit limit: ${money.sale(cust.credit_limit)}\n`;
          r += `Outstanding: ${money.sale(cust.outstanding_balance)}\n`;
        }
        r += `Terms: ${cust.payment_terms}${custMoney ? saleLegendLine() : ''}`;
        await bot.sendMessage(chatId, r, { parse_mode: 'Markdown' });
        return;
      }

      case 'check_balance': {
        // FIN-V1 (owner, 06-Aug-2026) — a customer's outstanding is money
        // data; this was the one ungated money read. FIN-V2 (owner,
        // 07-Oct-2026): admins ONLY — the finance seat pays what two admins
        // approved and sees no customer money.
        if (!auth.isAdmin(userId)) {
          await bot.sendMessage(chatId, 'Customer balances are visible to admins only.');
          return;
        }
        if (!intent.customer) { await bot.sendMessage(chatId, 'Which customer?'); return; }
        const cb = await crmService.getCustomer(intent.customer);
        if (!cb) { await bot.sendMessage(chatId, `Customer "${intent.customer}" not found.`); return; }
        await bot.sendMessage(chatId, `💰 ${cb.name}: Outstanding balance ${money.sale(cb.outstanding_balance)} (limit: ${money.sale(cb.credit_limit)})${saleLegendLine()}`);
        return;
      }

      case 'record_payment': {
        if (!intent.customer) { await bot.sendMessage(chatId, 'From which customer?'); return; }
        const amt = intent.price;
        if (!amt || amt <= 0) { await bot.sendMessage(chatId, 'How much was paid? e.g. "Record payment 50000 from Ibrahim via bank"'); return; }
        const methodMatch = text.match(/\b(bank|cash|transfer)\b/i);
        const payMethod = methodMatch ? methodMatch[1] : 'cash';
        // CUS-1 — a payment keys the LEDGER: the name must be canonical. A
        // typo here splits one customer's balance across two names, so an
        // unknown name becomes tappable candidates instead of a ledger row.
        {
          const customerEntity = require('../services/customerEntity');
          const resolved = await customerEntity.resolve({ name: intent.customer });
          const active = resolved && !customerEntity._internals.HIDDEN_STATUSES.has(customerEntity._internals.norm(resolved.status || 'Active'));
          if (active) {
            intent.customer = resolved.name; // canonical spelling into the ledger
          } else {
            const hits = (await customerEntity.search(intent.customer)).slice(0, 8);
            if (!hits.length) {
              await bot.sendMessage(chatId,
                `No customer matches "${intent.customer}". Payments can only be recorded for customers on the official list — check the spelling, or ask an admin to add them via 👥 CRM.`);
              return;
            }
            sessionStore.set(userId, {
              type: 'rp_pick_flow', step: 'pick', ttlMs: 10 * 60 * 1000,
              _custPick: hits.map((c) => ({ id: c.customer_id, name: c.name })),
              rpAmount: amt, rpMethod: payMethod,
            });
            await bot.sendMessage(chatId, `Which customer paid ${money.sale(amt)}? Tap one:`, {
              reply_markup: { inline_keyboard: hits.map((c, i2) => ([{ text: `👤 ${customerEntity.labelFor(c, hits)}`, callback_data: `rpk:${i2}` }])) },
            });
            return;
          }
        }
        const rpQueued2 = await requireApproval(bot, chatId, msg, userId, 'record_payment',
          { action: 'record_payment', customer: intent.customer, amount: amt, method: payMethod },
          await require('../services/approvalCards').buildPaymentCard({ customer: intent.customer, amount: amt, method: payMethod }));
        if (rpQueued2) return;
        const payRes = await crmService.recordPayment({ customer: intent.customer, amount: amt, method: payMethod, userId });
        if (payRes.status === 'completed') {
          await bot.sendMessage(chatId, `✅ Payment recorded: ${money.sale(payRes.paid)} from ${payRes.customer}.\nBalance: ${money.sale(payRes.previousBalance)} → ${money.sale(payRes.newBalance)}${saleLegendLine()}`);
        } else {
          await bot.sendMessage(chatId, payRes.message || 'Could not record payment.');
        }
        return;
      }

      case 'show_ledger': {
        if (!auth.isAdmin(userId)) { await bot.sendMessage(chatId, 'Ledger access is admin-only.'); return; }
        const customer = intent.customer || (text.match(/ledger\s+for\s+(.+?)(?:\s+from\s|\s+to\s|$)/i) || [])[1];
        const fromMatch = text.match(/from\s+(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})/i);
        const toMatch = text.match(/to\s+(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})/i);
        let fromDate = intent.fromDate || (fromMatch && parseLedgerDate(fromMatch[1]));
        let toDate = intent.toDate || (toMatch && parseLedgerDate(toMatch[1]));
        if (!fromDate || !toDate) { fromDate = null; toDate = null; }
        if (customer && String(customer).trim()) {
          const custName = String(customer).trim();
          const { entries: custEntries, totalDebit, totalCredit, outstanding, outstandingAsOfToday } = await accountingService.getCustomerLedger(custName, fromDate, toDate);
          if (!custEntries.length) {
            await bot.sendMessage(chatId, fromDate && toDate
              ? `No ledger entries for "${custName}" between ${fromDate} and ${toDate}.`
              : `No ledger entries found for "${custName}".`);
            return;
          }
          const rangeLabel = fromDate && toDate ? ` (${fromDate} to ${toDate})` : '';
          let ledgerText = `📒 *Ledger for ${custName}${rangeLabel}*\n\n`;
          custEntries.forEach((e) => {
            const dr = e.debit ? `DR ${money.sale(e.debit)}` : '';
            const cr = e.credit ? `CR ${money.sale(e.credit)}` : '';
            ledgerText += `${e.date} | ${dr}${cr} | Bal ${money.sale(e.running)}\n  ${e.narration}\n`;
          });
          ledgerText += `\n*Total DR: ${money.sale(totalDebit)} | Total CR: ${money.sale(totalCredit)} | Outstanding (${fromDate && toDate ? 'end of range' : 'total'}): ${money.sale(outstanding)}*`;
          ledgerText += `\n*Outstanding as of today: ${money.sale(outstandingAsOfToday)}*${saleLegendLine()}`;
          await sendLong(bot, chatId, ledgerText, { parse_mode: 'Markdown' });
          return;
        }
        const today = todayInLagos();  // TIME-1 — the daybook the owner means
        const entries = await accountingService.getDaybook(today);
        if (!entries.length) { await bot.sendMessage(chatId, `No ledger entries for ${fmtDate(today)}.`); return; }
        let ledgerText = `📒 *Ledger — ${fmtDate(today)}*\n\n`;
        entries.forEach((e) => {
          const dr = e.debit ? `DR ${fmtMoney(e.debit)}` : '';
          const cr = e.credit ? `CR ${fmtMoney(e.credit)}` : '';
          ledgerText += `${e.ledger_name}: ${dr}${cr} — ${e.narration}\n`;
        });
        await sendLong(bot, chatId, ledgerText, { parse_mode: 'Markdown' });
        return;
      }

      case 'trial_balance': {
        if (!auth.isAdmin(userId)) { await bot.sendMessage(chatId, 'Trial balance is admin-only.'); return; }
        const tb = await accountingService.getTrialBalance();
        if (!tb.length) { await bot.sendMessage(chatId, 'No ledger entries yet.'); return; }
        let tbText = `📊 *Trial Balance*\n\n`;
        let totalDr = 0, totalCr = 0;
        tb.forEach((a) => {
          tbText += `${a.account_name}: DR ${fmtMoney(a.totalDebit)} | CR ${fmtMoney(a.totalCredit)}\n`;
          totalDr += a.totalDebit; totalCr += a.totalCredit;
        });
        tbText += `\n*Totals: DR ${fmtMoney(totalDr)} | CR ${fmtMoney(totalCr)}*`;
        await sendLong(bot, chatId, tbText, { parse_mode: 'Markdown' });
        return;
      }

      case 'report_last_transactions': {
        if (!auth.isAdmin(userId)) { await bot.sendMessage(chatId, 'Only admin can view transactions.'); return; }
        const transactionsRepo = require('../repositories/transactionsRepository');
        const n = Math.min(parseInt(intent.price, 10) || 10, 30);
        let lastTxns = await transactionsRepo.getLast(Math.max(n, 50));
        const users = await usersRepository.getAll();
        const userById = new Map(users.map((u) => [String(u.user_id), u.name]));
        const userByName = new Map(users.map((u) => [u.name.toLowerCase(), u.user_id]));
        if (intent.customer && String(intent.customer).trim()) {
          const uid = userByName.get(String(intent.customer).trim().toLowerCase());
          if (uid) lastTxns = lastTxns.filter((t) => String(t.user) === String(uid));
          else lastTxns = lastTxns.filter((t) => (userById.get(String(t.user)) || '').toLowerCase().includes(String(intent.customer).toLowerCase()));
        }
        lastTxns = lastTxns.slice(0, n);
        if (!lastTxns.length) { await bot.sendMessage(chatId, intent.customer ? `No transactions found for "${intent.customer}".` : 'No transactions yet.'); return; }
        const escapeMd = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/_/g, '\\_').replace(/\*/g, '\\*');
        let out = `📋 *Last ${lastTxns.length} transaction(s)${intent.customer ? ` for ${escapeMd(intent.customer)}` : ''}*\n\n`;
        lastTxns.forEach((t, i) => {
          const userName = userById.get(String(t.user)) || t.user || '—';
          const ts = fmtDate(t.timestamp);
          out += `${i + 1}. ${ts} | *${escapeMd(userName)}* | ${escapeMd(t.action)} | ${escapeMd(t.design || '')} ${escapeMd(t.color || '')} | Qty ${t.qty} | ${escapeMd(t.customerName || '')} | ${escapeMd(t.status)}\n`;
        });
        out += `\n_User column in sheet stores Telegram ID; here we show name from Users._`;
        await sendLong(bot, chatId, out, { parse_mode: 'Markdown' });
        return;
      }

      case 'revert_last_transaction': {
        if (!auth.isAdmin(userId)) { await bot.sendMessage(chatId, 'Only admin can revert transactions.'); return; }
        const transactionsRepo = require('../repositories/transactionsRepository');
        const lastTxns = await transactionsRepo.getLast(1);
        if (!lastTxns.length) { await bot.sendMessage(chatId, 'No transactions to revert.'); return; }
        const t = lastTxns[0];
        if (t.status === 'reverted') { await bot.sendMessage(chatId, 'Last transaction is already reverted.'); return; }
        if (t.action !== 'sale_bundle' || !t.saleRefId) {
          await bot.sendMessage(chatId, `Last transaction is "${t.action}" (no SaleRefId). Only sale_bundle (approved sales) can be reverted.`);
          return;
        }
        // Build a human-readable summary of what's about to be reverted so
        // the 2nd admin can audit before approving. We hand the original
        // sale's request_id and txn timestamp into the approval payload so
        // the executor can roll back inventory + ledger and mark the
        // original transaction row "reverted" once approved.
        let summaryDetail = '';
        try {
          const approvalRow = await approvalQueueRepository.getByRequestId(t.saleRefId);
          const aj = approvalRow?.actionJSON || {};
          if (aj && Array.isArray(aj.items)) {
            const totalItems = aj.items.length;
            summaryDetail = `\nOriginal sale: ${aj.customer || '?'} · ${totalItems} item(s) · request \`${t.saleRefId}\``;
          }
        } catch (_) { /* best-effort */ }
        const queued = await requireApproval(bot, chatId, msg, userId, 'revert_sale_bundle',
          { action: 'revert_sale_bundle', saleRefId: t.saleRefId, txnTimestamp: t.timestamp, txnUser: t.user, txnAction: t.action },
          `Revert last transaction${summaryDetail}`);
        if (queued) return;
        // Should be unreachable — revert_sale_bundle is in
        // ALWAYS_APPROVAL_ACTIONS so requireApproval always queues. Keep a
        // fallback message just in case the risk config drifts.
        await bot.sendMessage(chatId, '⚠️ Could not queue revert for approval. Check risk configuration.');
        return;
      }

      case 'add_bank': {
        if (!auth.isAdmin(userId)) { await bot.sendMessage(chatId, 'Only admin can manage banks.'); return; }
        if (!intent.bankName) { await bot.sendMessage(chatId, 'Which bank? e.g. "Add bank GTBank"'); return; }
        const all = await settingsRepo.getAll();
        const banks = (all.BANK_LIST || '').split(',').map((b) => b.trim()).filter(Boolean);
        if (banks.map((b) => b.toLowerCase()).includes(intent.bankName.toLowerCase())) {
          await bot.sendMessage(chatId, `Bank "${intent.bankName}" already exists.`);
          return;
        }
        banks.push(intent.bankName);
        await settingsRepo.set('BANK_LIST', banks.join(','));
        await bot.sendMessage(chatId, `✅ Bank "${intent.bankName}" added. Banks: ${banks.join(', ')}`);
        return;
      }

      case 'remove_bank': {
        if (!auth.isAdmin(userId)) { await bot.sendMessage(chatId, 'Only admin can manage banks.'); return; }
        if (!intent.bankName) { await bot.sendMessage(chatId, 'Which bank? e.g. "Remove bank GTBank"'); return; }
        const allS = await settingsRepo.getAll();
        let banksList = (allS.BANK_LIST || '').split(',').map((b) => b.trim()).filter(Boolean);
        const before = banksList.length;
        banksList = banksList.filter((b) => b.toLowerCase() !== intent.bankName.toLowerCase());
        if (banksList.length === before) { await bot.sendMessage(chatId, `Bank "${intent.bankName}" not found.`); return; }
        await settingsRepo.set('BANK_LIST', banksList.join(','));
        await bot.sendMessage(chatId, `✅ Bank "${intent.bankName}" removed. Banks: ${banksList.join(', ') || 'none'}`);
        return;
      }

      case 'list_banks': {
        const allB = await settingsRepo.getAll();
        const bankList = (allB.BANK_LIST || '').split(',').map((b) => b.trim()).filter(Boolean);
        await bot.sendMessage(chatId, bankList.length ? `Registered banks: ${bankList.join(', ')}` : 'No banks registered. Admin can add with "Add bank GTBank".');
        return;
      }

      case 'add_user': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Only admin can add users.');
          return;
        }
        // Consolidated onboarding: every add-user path funnels into the single
        // Add Employee flow (branch → dept → warehouses → role → dual-admin
        // approval). When the NL command carried an ID/name, prefill them.
        const userAddFlow = require('../flows/userAddFlow');
        const telegramId = intent.price != null ? String(Math.floor(Number(intent.price))) : null;
        const newUserName = (intent.customer || intent.salesperson || '').trim();
        const prefill = (telegramId && telegramId !== 'NaN')
          ? { telegram_id: telegramId, first_name: newUserName, source: 'admin' }
          : null;
        await userAddFlow.start(bot, chatId, String(userId), null, prefill);
        return;
      }

      case 'assign_task': {
        // Tappable picker is the canonical entry point now — NL just launches it.
        await taskFlow.startAssign(bot, chatId, userId, null);
        return;
      }

      case 'my_tasks': {
        // Send a fresh anchor message; taskFlow.showMyTasks edits in place.
        const sent = await bot.sendMessage(chatId, 'Loading your tasks…');
        await taskFlow.showMyTasks(bot, chatId, userId, sent.message_id);
        return;
      }

      case 'add_contact': {
        const name = intent.customer || intent.salesperson || '';
        const typeMatch = text.match(/\b(worker|customer|agent|supplier|other)\b/i);
        const contactType = (intent.design && /^(worker|customer|agent|supplier|other)$/i.test(intent.design)) ? intent.design : (typeMatch ? typeMatch[1] : 'other');
        const phoneMatch = text.match(/phone\s*[:\s]*([+\d\s\-]+)/i) || text.match(/(\+\d[\d\s\-]+)/);
        const phone = phoneMatch ? phoneMatch[1].trim() : '';
        const addressMatch = text.match(/address\s*[:\s]*([^,]+)/i);
        const address = addressMatch ? addressMatch[1].trim() : '';
        const notesMatch = text.match(/notes?\s*[:\s]*([^,]+)/i);
        const notes = notesMatch ? notesMatch[1].trim() : '';
        if (!name) {
          await bot.sendMessage(chatId, 'Please provide contact name and type. Example: "Add contact Ibrahim, worker, phone +2348012345678, address Kano".');
          return;
        }
        const actionJSON = { action: 'add_contact', name, phone, type: contactType, address, notes };
        const summary = `Add contact: ${name} (${contactType})${phone ? ', ' + phone : ''}${address ? ', ' + address : ''}`;
        const addContactQueued = await requireApproval(bot, chatId, msg, userId, 'add_contact', actionJSON, summary);
        if (addContactQueued) return;
        const contactsRepo = require('../repositories/contactsRepository');
        await contactsRepo.append({ name, phone, type: contactType, address, notes });
        await bot.sendMessage(chatId, `✅ Contact added: ${name} (${contactType})${phone ? ', ' + phone : ''}.`);
        return;
      }

      case 'list_contacts': {
        const contactsRepo = require('../repositories/contactsRepository');
        const filterType = intent.design && /^(worker|customer|agent|supplier|other)$/i.test(intent.design) ? intent.design : null;
        const list = filterType ? await contactsRepo.getByType(filterType) : await contactsRepo.getAll();
        if (!list.length) {
          await bot.sendMessage(chatId, filterType ? `No ${filterType} contacts.` : 'Phonebook is empty.');
          return;
        }
        let out = filterType ? `📇 *${filterType} contacts*\n\n` : '📇 *Phonebook*\n\n';
        list.slice(0, 30).forEach((c) => { out += `${c.name} (${c.type})${c.phone ? ' — ' + c.phone : ''}\n`; });
        if (list.length > 30) out += `\n... and ${list.length - 30} more.`;
        await sendLong(bot, chatId, out, { parse_mode: 'Markdown' });
        return;
      }

      case 'search_contact': {
        const q = intent.customer || text.replace(/find|in phonebook|search/gi, '').trim();
        if (!q) {
          await bot.sendMessage(chatId, 'Who do you want to find? Example: "Find Ibrahim in phonebook".');
          return;
        }
        const contactsRepo = require('../repositories/contactsRepository');
        const found = await contactsRepo.searchByName(q);
        if (!found.length) {
          await bot.sendMessage(chatId, `No contact found for "${q}".`);
          return;
        }
        let out = `📇 *Contacts matching "${q}"*\n\n`;
        found.forEach((c) => { out += `${c.name} — ${c.type}${c.phone ? ', ' + c.phone : ''}${c.address ? ', ' + c.address : ''}\n`; });
        await bot.sendMessage(chatId, out, { parse_mode: 'Markdown' });
        return;
      }

      case 'mark_task_done': {
        /* TSK-FIX (owner, 26-Aug-2026) — RETIRED.
         *
         * This path wrote `submitted` straight onto the sheet and DM'd every
         * admin an "Approve completion" card of its own. It bypassed the
         * state machine entirely, which meant: no TaskEvents row (the history
         * the work-assessment data is built from), no state validation (a task
         * still in `assigned` could jump to `submitted`), and — the costly one
         * — approving through that card never called
         * incentivesRepository.markAwaitingPayout, so an incentivized task was
         * marked complete while the worker's bonus silently vanished from the
         * Payouts queue.
         *
         * The phrase still works; it now opens My Tasks, where ✅ Mark done
         * runs the real transition.
         */
        const sent = await bot.sendMessage(chatId, 'Loading your tasks…');
        await taskFlow.showMyTasks(bot, chatId, userId, sent.message_id);
        return;
      }

      case 'give_sample': {
        if (!intent.design) {
          await bot.sendMessage(chatId, 'Which design? e.g. "Give sample of 44200 Shade 3 to CJE"');
          return;
        }
        sessionStore.set(userId, {
          type: 'sample_flow', step: 'customer', design: intent.design, shade: intent.shade || '',
          requestedBy: userId,
        });
        if (intent.customer) {
          const session = sessionStore.get(userId);
          session.customer = intent.customer;
          session.step = 'type';
          sessionStore.set(userId, session);
          await bot.sendMessage(chatId, `Design: *${intent.design}*${intent.shade ? ' Shade ' + intent.shade : ''}\nCustomer: *${intent.customer}*\n\nSelect sample type:`, {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: [[
              { text: 'Type A', callback_data: 'smpt:A' },
              { text: 'Type B', callback_data: 'smpt:B' },
              { text: 'Type C', callback_data: 'smpt:C' },
            ]] },
          });
        } else {
          const pastCustomers = await transactionsRepo.getCustomersByDesign(intent.design);
          let customerNames = pastCustomers;
          if (!customerNames.length) {
            const customersRepo = require('../repositories/customersRepository');
            const allCust = await customersRepo.getAll();
            customerNames = allCust.filter((c) => c.status === 'Active' && c.name).map((c) => c.name);
          }
          const rows = [];
          for (let i = 0; i < customerNames.length; i += 2) {
            const row = [{ text: customerNames[i], callback_data: `smpc:${customerNames[i].slice(0, 50)}` }];
            if (customerNames[i + 1]) row.push({ text: customerNames[i + 1], callback_data: `smpc:${customerNames[i + 1].slice(0, 50)}` });
            rows.push(row);
          }
          if (rows.length > 20) rows.splice(20);
          rows.push([{ text: '➕ New customer', callback_data: 'smpc:__new__' }]);
          await bot.sendMessage(chatId, `Design: *${intent.design}*${intent.shade ? ' Shade ' + intent.shade : ''}\n\nSelect customer:`, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
        }
        return;
      }

      case 'return_sample': {
        const sid = intent.sampleId || (text.match(/SMP-\d{8}-[A-Za-z0-9]{3,8}/) || [])[0];
        if (!sid) { await bot.sendMessage(chatId, 'Which sample? e.g. "Sample SMP-20260221-001 returned"'); return; }
        const sample = await samplesRepo.getById(sid);
        if (!sample) { await bot.sendMessage(chatId, `Sample ${sid} not found.`); return; }
        if (sample.status !== 'with_customer') { await bot.sendMessage(chatId, `Sample ${sid} status is already: ${sample.status}`); return; }
        await samplesRepo.updateStatus(sid, 'returned', userId);
        await bot.sendMessage(chatId, `✅ Sample *${sid}* marked as returned.\n\nDesign: ${sample.design}${sample.shade ? ' Shade ' + sample.shade : ''}\nCustomer: ${sample.customer}\nType: ${sample.sample_type}`, { parse_mode: 'Markdown' });
        return;
      }

      case 'update_sample': {
        const sid = intent.sampleId || (text.match(/SMP-\d{8}-[A-Za-z0-9]{3,8}/) || [])[0];
        if (!sid) { await bot.sendMessage(chatId, 'Which sample? e.g. "Sample SMP-xxx lost" or "Sample SMP-xxx converted"'); return; }
        const sample = await samplesRepo.getById(sid);
        if (!sample) { await bot.sendMessage(chatId, `Sample ${sid} not found.`); return; }
        if (sample.status !== 'with_customer') { await bot.sendMessage(chatId, `Sample ${sid} status is already: ${sample.status}`); return; }
        const lowerText = text.toLowerCase();
        let newStatus = 'with_customer';
        if (lowerText.includes('lost')) newStatus = 'lost';
        else if (lowerText.includes('convert')) newStatus = 'converted_to_order';
        else {
          await bot.sendMessage(chatId, `What status? Say "${sid} lost" or "${sid} converted".`);
          return;
        }
        await samplesRepo.updateStatus(sid, newStatus, userId);
        await bot.sendMessage(chatId, `✅ Sample *${sid}* marked as *${newStatus}*.\n\nDesign: ${sample.design}${sample.shade ? ' Shade ' + sample.shade : ''}\nCustomer: ${sample.customer}`, { parse_mode: 'Markdown' });
        return;
      }

      case 'sample_status': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Sample status report is admin-only.');
          return;
        }
        await sendSampleStatusReport(bot, chatId, intent.design || null);
        return;
      }

      case 'customer_history': {
        if (!intent.customer) { await bot.sendMessage(chatId, 'Which customer? e.g. "Customer history CJE"'); return; }
        await sendCustomerHistoryReport(bot, chatId, intent.customer);
        return;
      }

      case 'customer_ranking': {
        if (!config.access.adminIds.includes(userId)) { await bot.sendMessage(chatId, 'Customer ranking is admin-only.'); return; }
        await sendCustomerRankingReport(bot, chatId);
        return;
      }

      case 'customer_pattern': {
        if (!intent.customer) { await bot.sendMessage(chatId, 'Which customer? e.g. "What does CJE buy"'); return; }
        await sendCustomerPatternReport(bot, chatId, intent.customer);
        return;
      }

      case 'add_followup': {
        if (!config.access.adminIds.includes(userId)) { await bot.sendMessage(chatId, 'Only admin can schedule follow-ups.'); return; }
        if (!intent.customer) { await bot.sendMessage(chatId, 'Which customer? e.g. "Follow up with CJE on 28-02-2026 about payment"'); return; }
        const fDate = intent.salesDate ? parseLedgerDate(intent.salesDate) : null;
        if (!fDate) { await bot.sendMessage(chatId, 'Please include a date. e.g. "Follow up with CJE on 28-02-2026 about pending payment"'); return; }
        const reasonMatch = text.match(/\b(?:about|for|regarding|re)\s+(.+)/i);
        const reason = reasonMatch ? reasonMatch[1].trim() : text.replace(/follow\s*up\s*(with)?\s*/i, '').replace(intent.customer, '').replace(intent.salesDate || '', '').replace(/on\s*/i, '').trim() || 'General follow-up';
        // CUS-2 — canonicalize the typed spelling so the follow-up files
        // under the real customer, not a typo orphan.
        let followCust = intent.customer;
        try {
          const c0 = await require('../services/customerEntity').resolve({ name: followCust });
          if (c0) followCust = c0.name;
        } catch (_) { /* raw spelling still records */ }
        const saved = await customerFollowupsRepo.append({ customer: followCust, reason, followup_date: fDate, created_by: userId });
        await bot.sendMessage(chatId, `✅ Follow-up scheduled: *${saved.followup_id}*\n\nCustomer: ${followCust}\nDate: ${fmtDate(fDate)}\nReason: ${reason}\n\nYou'll be reminded on ${fmtDate(fDate)}.`, { parse_mode: 'Markdown' });
        return;
      }

      case 'add_customer_note': {
        if (!intent.customer) { await bot.sendMessage(chatId, 'Which customer? e.g. "Note for CJE: wants bulk discount"'); return; }
        const noteText = text.replace(/^note\s*(for)?\s*/i, '').replace(new RegExp(intent.customer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '').replace(/^[\s:]+/, '').trim();
        if (!noteText) { await bot.sendMessage(chatId, 'What is the note? e.g. "Note for CJE: prefers Shade 3"'); return; }
        // CUS-2 — canonicalize the typed spelling (typo notes were orphans).
        let noteCust = intent.customer;
        try {
          const c0 = await require('../services/customerEntity').resolve({ name: noteCust });
          if (c0) noteCust = c0.name;
        } catch (_) { /* raw spelling still records */ }
        const saved = await customerNotesRepo.append({ customer: noteCust, note: noteText, created_by: userId });
        await bot.sendMessage(chatId, `✅ Note saved for *${noteCust}*: ${noteText}`, { parse_mode: 'Markdown' });
        return;
      }

      case 'show_customer_notes': {
        if (!intent.customer) { await bot.sendMessage(chatId, 'Which customer? e.g. "Show notes for CJE"'); return; }
        await sendCustomerNotesReport(bot, chatId, intent.customer);
        return;
      }

      case 'upload_receipt': {
        await startReceiptFlow(bot, chatId, userId);
        return;
      }

      case 'supply_request': {
        await startSupplyRequestFlow(bot, chatId, userId);
        return;
      }

      case 'manage_users': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Only admin can manage users.');
          return;
        }
        await showUserManagement(bot, chatId, userId);
        return;
      }

      case 'manage_departments': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Only admin can manage departments.');
          return;
        }
        const depts = await departmentsRepo.getAll();
        let text = '🏢 *Departments*\n\n';
        for (const d of depts) {
          text += `*${d.dept_name}* (${d.dept_id})\n  Activities: ${d.allowed_activities.join(', ')}\n  Status: ${d.status}\n\n`;
        }
        await sendLong(bot, chatId, text, { parse_mode: 'Markdown' });
        return;
      }

      case 'inventory_details': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Inventory details is admin-only.');
          return;
        }
        await bot.sendMessage(chatId, '📦 *Inventory Details*\n\nSelect view:', {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [
            [{ text: '🏭 Warehouse wise', callback_data: 'inv:wh' }],
            [{ text: '📦 Design wise', callback_data: 'inv:design' }],
            [{ text: '⬅ Back to menu', callback_data: 'act:__back__' }],
          ] },
        });
        return;
      }

      case 'sales_report_interactive': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Sales report is admin-only.');
          return;
        }
        { const card = salesReportFlow.periodCard(); await bot.sendMessage(chatId, card.text, card.opts); } // SRP-1
        return;
      }

      case 'supply_details': {
        // SDS-1 — the shade-stock drill renders only for admins + Dispatch.
        const sdsRows = (await require('../flows/stockByShadeFlow').canUse(userId))
          ? [[{ text: '🎨 Stock by shade', callback_data: 'sds:start' }]] : [];
        await bot.sendMessage(chatId, '📊 *Supply Details*\n\nSelect view:', {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [
            [{ text: '📦 Design / Product wise', callback_data: 'sd:design' }],
            [{ text: '👤 Customer wise', callback_data: 'sd:customer' }],
            [{ text: '🏭 Warehouse wise', callback_data: 'sd:warehouse' }],
            ...sdsRows,
            menuNav.backToMenuRow(),
          ] },
        });
        return;
      }

      case 'create_order': {
        if (!config.access.adminIds.includes(userId)) {
          await bot.sendMessage(chatId, 'Only admin can create orders.');
          return;
        }
        await startOrderFlow(bot, chatId, userId);
        return;
      }

      case 'my_orders': {
        const orders = await ordersRepo.getByAssignee(userId);
        if (!orders.length) {
          await bot.sendMessage(chatId, 'You have no pending supply orders.');
          return;
        }
        let out = '📋 *Your Supply Orders*\n\n';
        for (const o of orders) {
          const icon = o.status === 'accepted' ? '✅' : '⏳';
          out += `${icon} *${o.order_id}*\n  Design: ${o.design} | Customer: ${o.customer}\n  Qty: ${o.quantity} | Date: ${o.scheduled_date}\n  Payment: ${o.payment_status} | Status: ${o.status}\n\n`;
        }
        const accepted = orders.filter((o) => o.status === 'accepted');
        if (accepted.length) {
          out += `To mark delivered: "Delivered ${accepted[0].order_id}"`;
        }
        await sendLong(bot, chatId, out, { parse_mode: 'Markdown' });
        return;
      }

      case 'mark_order_delivered': {
        const oid = intent.orderId || (text.match(/ORD-\d{8}-[A-Za-z0-9]{3,8}/) || [])[0];
        if (!oid) {
          await bot.sendMessage(chatId, 'Please specify order ID. Example: "Delivered ORD-20260221-001".');
          return;
        }
        await executeMarkOrderDelivered(bot, chatId, userId, oid);
        return;
      }

      default: {
        await bot.sendMessage(chatId, helpText());
      }
    }
  } catch (err) {
    await bot.sendMessage(chatId, `Error: ${err.message || 'Something went wrong. Please try again.'}`);
  }
}

function helpText() {
  return `Type *hi* to see your personalized activity menu.

*Quick Commands:*

📦 *Supply Request* — Guided tappable flow (warehouse → design → customer → date)
📦 "Sell 5801, 5802 to Ibrahim, salesperson Abdul, cash, date today" — Text-based supply
↩️ "Return than 2 from Bale 5801"
🔄 "Transfer Bale 5801 to Kano"
💲 "Update price of 44200 BLACK to 1500"
📦 "How much 44200 BLACK do we have?"
📋 "Show Bales for design 44200"

*Reports:*
📊 "Supply details" / "Sales report" / "Inventory details"
📦 "Stock summary" / "Customer ranking"

*CRM:*
👤 "Add customer Ibrahim" / "Customer history CJE"
📝 "Note for CJE: wants bulk discount"

*Samples & Orders:*
🧪 "Give sample of 44200 to CJE" / "Sample status"
📦 "Create order" / "My orders"

*Receipts:*
🧾 "Upload receipt" — Upload payment receipt

*Admin:*
👥 "Manage users" — Assign departments & warehouses
🏢 "Manage departments" — View department activities

*Ledger (admin):*
/ledger <customer_id> / /balance <customer_id> / /payment <customer_id> <amount>`;
}

/* ─── GREETING MENU ─── */

const GREETINGS = /^(hi|hello|hey|start|menu|home|main\s*menu)$/i;

/**
 * Build the hub-based greeting menu.
 * Activities belonging to a hub are collapsed behind a single hub button;
 * only standalone activities (hub === null) remain at top level alongside
 * the hubs. The order is the menu register's, never usage (BUSINESS_RULES
 * 15); the person's own row under the grid is drawn by menuFavourites
 * (MNU-2). A hub containing only one allowed sub-activity is
 * auto-promoted to top level (no redundant single-item drilldown).
 */
async function buildGreetingMenuMarkup(userId, showAll = false, chatId = null) {
  const isAdminUser = config.access.adminIds.includes(userId);
  const user = await usersRepository.findByUserId(userId);
  // Multi-dept users (e.g. Yarima in Sales + Dispatch) see the UNION
  // of allowed activities across every department they belong to —
  // this is the natural "I can do anything any of my departments can
  // do" behavior. Falls back to the single-dept legacy field if the
  // multi-dept array isn't populated yet.
  const userDepts = (user && Array.isArray(user.departments) && user.departments.length)
    ? user.departments
    : (user && user.department ? [user.department] : (isAdminUser ? ['Admin'] : []));
  const deptName = userDepts[0] || (isAdminUser ? 'Admin' : '');

  // MKT-1 — marketer / salesman get a controlled, single-tile menu ("My
  // Products"), independent of any department activities. Admins are never
  // treated as a field role.
  const fieldRole = (!isAdminUser && user) ? fieldRoles.classify(user.role) : null;

  let allowed = [];
  const TASK_CODES = new Set(['assign_task', 'snap_task', 'my_tasks', 'team_tasks', 'pending_signoff', 'payouts']);
  if (fieldRole) {
    allowed = activityRegistry.filterByCodes(['my_products']);
  } else if (isAdminUser) {
    // Admin sees the entire registry; we'll still let taskFlow gate the
    // Task hub entries below so non-managing admins are not noisy with
    // every task tile (admins ARE managers by definition, so all 4 show).
    allowed = activityRegistry.getAll().filter((a) => !TASK_CODES.has(a.code));
  } else if (userDepts.length) {
    const seen = new Set();
    for (const name of userDepts) {
      const dept = await departmentsRepo.findByName(name);
      if (!dept) continue;
      for (const a of activityRegistry.filterByCodes(dept.allowed_activities)) {
        // Skip task codes — they're injected per-user below, not from
        // Departments.allowed_activities.
        if (TASK_CODES.has(a.code)) continue;
        if (!seen.has(a.code)) {
          seen.add(a.code);
          allowed.push(a);
        }
      }
    }
  }

  // Inject Task hub activities based on user attributes (admin / manages).
  if (!fieldRole) try {
    const taskCodes = await taskFlow.visibleTaskActivityCodes(userId);
    for (const a of activityRegistry.filterByCodes(taskCodes)) {
      allowed.push(a);
    }
  } catch (e) {
    logger.warn(`buildGreetingMenuMarkup: taskFlow visibility failed: ${e.message}`);
  }

  // ATT-C1 — Inject the "📍 Mark Attendance" tile for users that admin has
  // added to ATTENDANCE_REQUIRED_USERS. Hub is null on the registry entry,
  // so this is the ONLY path that surfaces the tile. Admins also get the
  // tile if they happen to be in the required list (test path).
  if (!fieldRole) try {
    const attendanceService = require('../services/attendanceService');
    const isReq = await attendanceService.isRequired(userId);
    if (isReq) {
      for (const a of activityRegistry.filterByCodes(['mark_attendance'])) {
        if (!allowed.find((x) => x.code === a.code)) allowed.push(a);
      }
    }
  } catch (e) {
    logger.warn(`buildGreetingMenuMarkup: attendance visibility failed: ${e.message}`);
  }

  // SSA-1 — 🏬 Store Sales / 📒 Customer Supplies follow the admin-ticked
  // places on the person's Users row, never a department CSV: a grant adds
  // both tiles, no grant removes both. Admins are untouched.
  if (!fieldRole) {
    try { require('../services/salesAccessService').adjustMenu(user, isAdminUser, allowed, activityRegistry); } catch (e) {
      logger.warn(`buildGreetingMenuMarkup: sales access scope failed: ${e.message}`);
    }
  }

  // PAY-1 — 💳 Payments is injected for EVERY user, not drawn from a
  // department's allowed_activities. Asking for money you are owed is not
  // a departmental duty: the owner's own system design lists "Abdul,
  // Yarima, Shreya, John, other employees or contractor" as the people
  // who raise these. Gating it behind a CSV would mean a new employee
  // silently cannot ask to be paid until someone edits a sheet. Every
  // write behind the tile is dual-admin approved, and the pickers show a
  // person only their own registered account, so surfacing it costs
  // nothing in safety.
  // REQ-1 — 📨 My Requests rides the same universal injection: anyone who
  // can raise a request can see where it stands.
  for (const a of activityRegistry.filterByCodes(['payments', 'my_requests'])) {
    if (!allowed.find((x) => x.code === a.code)) allowed.push(a);
  }
  // PRS-1 — 🆕 Add Prospect for the people who meet buyers: marketers,
  // salesmen and the Sales / Marketing departments, with no sheet edit.
  if (require('../services/prospectDoor').maySee(user)) {
    for (const a of activityRegistry.filterByCodes(['add_prospect'])) {
      if (!allowed.find((x) => x.code === a.code)) allowed.push(a);
    }
  }
  // TAG-1 — 🏪 Tag a Shop for every employee, with no sheet edit. A marketer or
  // salesman gets it as a tile of its own: their menu has no section screens.
  for (const a of activityRegistry.filterByCodes(['tag_shop'])) {
    if (!allowed.find((x) => x.code === a.code)) allowed.push(fieldRole ? { ...a, hub: null } : a);
  }

  if (!allowed.length) {
    return {
      empty: true,
      text: '👋 Welcome! You have no activities assigned yet.\nPlease ask your admin to assign you to a department.',
      reply_markup: { inline_keyboard: [] },
    };
  }

  // SHT-1 — the per-user usage counts are gone with the UserPrefs sheet.
  // MNU-1 / audit D-3 froze this grid to registry order, so every read of
  // those counts was already being discarded; `count` stays on the entries
  // only because the shared shapes below still carry the field.
  const counts = {};
  const { hubs, standalone } = activityRegistry.groupByHub(allowed);

  // Build a unified list of entries (hub OR standalone activity),
  // in the menu register's order. `count` is always 0 and sorts nothing.
  const entries = [];
  for (const { hub, activities } of hubs) {
    if (hub.opens) { entries.push({ kind: 'door', hub, activity: activities[0], count: 0 }); continue; } // NAV-3
    if (activities.length === 1) {
      // Promote a single-item hub directly to top level.
      const a = activities[0];
      entries.push({ kind: 'activity', activity: a, count: counts[a.code] || 0 });
    } else {
      const agg = activities.reduce((s, a) => s + (counts[a.code] || 0), 0);
      entries.push({ kind: 'hub', hub, activities, count: agg });
    }
  }
  for (const a of standalone) {
    entries.push({ kind: 'activity', activity: a, count: counts[a.code] || 0 });
  }

  // MNU-1 / audit D-3 — the grid used to be sorted by each user's usage
  // counts, so it re-ordered between emissions: four of six positions moved
  // ten minutes apart. The surface people hit most often was the one they
  // could not build muscle memory for. Registry order is fixed and semantic,
  // so a tile stays where it was yesterday.
  //
  // Counts are still recorded (they feed the usage analytics and the hub
  // aggregates above) — they simply no longer move buttons under people.
  // MNU-2 (24-Dec-2026) — what a person opens most has ONE row of its own,
  // UNDER the frozen grid (above it, every tile would move whenever the row
  // appears or goes). It is never a re-sort of the grid itself.

  const MAX_MENU = 6;
  const visible = showAll ? entries : entries.slice(0, MAX_MENU);

  const rows = [];
  for (let i = 0; i < visible.length; i += 2) {
    const row = [entryToButton(visible[i])];
    if (visible[i + 1]) row.push(entryToButton(visible[i + 1]));
    rows.push(row);
  }
  // MNU-2 — the person's own row: first screen only, their own chat only (a
  // group must not see it), never a field role. It never moves a grid tile.
  if (!showAll && !fieldRole && chatId != null && String(chatId) === String(userId)) {
    const favRow = await menuFavourites.rowFor(userId, entries, MAX_MENU);
    if (favRow.length) rows.push(favRow);
  }
  if (!showAll && entries.length > MAX_MENU) {
    rows.push([{ text: `📋 More Options (${entries.length - MAX_MENU})`, callback_data: 'act:__more__' }]);
  }

  const name = (user && user.name) || 'there';
  const deptBadge = deptName ? ` (${deptName})` : '';
  return {
    empty: false,
    text: `👋 Hi *${name}*${deptBadge}! What would you like to do?`,
    reply_markup: { inline_keyboard: rows },
  };
}

function entryToButton(entry) {
  if (entry.kind === 'hub') {
    return {
      text: `${entry.hub.icon} ${entry.hub.label}`,
      callback_data: `act:__hub__:${entry.hub.id}`,
    };
  }
  const a = entry.activity;
  // NAV-3 — a door: the module's own name, the activity's own callback.
  if (entry.kind === 'door') return { text: `${entry.hub.icon} ${entry.hub.label}`, callback_data: a.callback };
  return { text: `${a.icon} ${a.label}`, callback_data: a.callback };
}

/**
 * MNU-1 — the ONE place menu rendering decides where its answer lands.
 *
 * Every menu surface (the summoned greeting, a hub, More Options, Back to
 * menu) routes through here, so the anchor policy lives in exactly one
 * function instead of being re-implemented per call site.
 *
 * Behind MENU_ANCHOR_ENABLED. With the flag off this is byte-for-byte the
 * legacy behaviour — send when asked to send, edit the tapped message when
 * asked to edit — which is what makes the rollback a single Settings cell.
 *
 * @param {object} p
 * @param {number|string} p.chatId
 * @param {string} p.userId
 * @param {{text:string, reply_markup?:object, empty?:boolean}} p.markup
 * @param {string} p.view              e.g. 'main_menu' | 'hub:finance'
 * @param {object} [p.viewParams]      small UI cursor (page, filter) — never data
 * @param {number} [p.tappedMessageId] the message the button sat on, if any
 * @param {object} [p.callbackQuery]   for the "menu moved" toast
 * @param {boolean} [p.userInitiated]  triggered by an incoming user MESSAGE
 */
async function renderMenuView(bot, { chatId, userId, markup, view, viewParams = {},
  tappedMessageId = null, callbackQuery = null, userInitiated = false }) {
  const sendFresh = async () => {
    if (markup.empty) return bot.sendMessage(chatId, markup.text);
    return bot.sendMessage(chatId, markup.text, {
      parse_mode: 'Markdown', reply_markup: markup.reply_markup, disable_notification: true,
    });
  };
  const editAt = async (mid) => bot.editMessageText(markup.text, {
    chat_id: chatId, message_id: mid,
    parse_mode: 'Markdown', reply_markup: markup.reply_markup,
  });

  let enabled = false;
  try {
    const s = await settingsRepo.getAll();
    enabled = Number(s.MENU_ANCHOR_ENABLED ?? 0) === 1;
  } catch (_) { /* unreadable settings → legacy path, never the new one */ }

  // ── legacy path: exactly what shipped before MNU-1 ──
  if (!enabled) {
    if (tappedMessageId && !markup.empty) {
      await editAt(tappedMessageId).catch(async () => { await sendFresh(); });
      return;
    }
    await sendFresh();
    return;
  }

  // ── anchored path ──
  // The lock covers read → decide → write only. Telegram calls happen
  // outside it, or one slow round-trip would serialise every chat.
  const decision = await menuAnchor.withChatLock(chatId, async () =>
    menuAnchor.decide({ chatId, userInitiated }));

  if (decision.action === 'edit' && !markup.empty) {
    try {
      await editAt(decision.anchorMessageId);
      await menuAnchor.withChatLock(chatId, async () => {
        menuAnchor.compareAndSet(chatId, decision.anchorMessageId, {
          anchorMessageId: decision.anchorMessageId, view, viewParams,
        });
      });
      return;
    } catch (e) {
      if (isNotModified(e)) return; // screen already correct — not a failure
      /* anchor gone (deleted, or a photo message) → fall through and re-anchor */
    }
  }

  // Send BEFORE retiring the old one. If the send fails the user still has a
  // working menu; delete-first plus a failed send leaves them with nothing
  // and no way back.
  const sent = await sendFresh();
  const newId = sent && sent.message_id;
  if (!newId) return;

  const won = await menuAnchor.withChatLock(chatId, async () =>
    menuAnchor.compareAndSet(chatId, decision.anchorMessageId, {
      anchorMessageId: newId, view, viewParams,
    }));

  if (!won) {
    // A concurrent tap re-anchored first. Ours is now a duplicate menu, so
    // clean up after ourselves rather than leaving two live menus.
    await menuAnchor.retire(bot, chatId, newId);
    return;
  }

  if (decision.anchorMessageId && decision.anchorMessageId !== newId) {
    await menuAnchor.retire(bot, chatId, decision.anchorMessageId);
  }
  // A silent re-anchor is as disorienting as the bug it fixes — the menu
  // vanishes from under the user's finger with no explanation.
  if (decision.action === 'reanchor' && callbackQuery && callbackQuery.id) {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Menu moved to the bottom ↓' })
      .catch(() => {});
  }
  if (tappedMessageId && tappedMessageId !== newId
      && tappedMessageId !== decision.anchorMessageId) {
    // The button the user pressed lived on some other message — strip it so
    // an abandoned keyboard cannot be tapped into unexpected state.
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: chatId, message_id: tappedMessageId }).catch(() => {});
  }
}

async function buildGreetingMenu(bot, chatId, userId, showAll = false) {
  const markup = await buildGreetingMenuMarkup(userId, showAll, chatId);
  await renderMenuView(bot, {
    chatId, userId, markup,
    view: showAll ? 'main_menu.all' : 'main_menu',
    viewParams: { showAll: !!showAll },
  });
}

/**
 * Render a hub's sub-activities in place (editing the tapped message).
 * Sub-activities stand in the menu register's order (BUSINESS_RULES 15).
 */
async function renderHubSubmenu(bot, chatId, messageId, userId, hubId, callbackQuery = null) {
  const hub = activityRegistry.getHub(hubId);
  if (!hub) {
    await bot.sendMessage(chatId, 'Unknown menu section.');
    return;
  }

  const isAdminUser = config.access.adminIds.includes(userId);
  const user = await usersRepository.findByUserId(userId);
  const userDepts = (user && Array.isArray(user.departments) && user.departments.length)
    ? user.departments
    : (user && user.department ? [user.department] : (isAdminUser ? ['Admin'] : []));

  let allowed = [];
  const TASK_CODES = new Set(['assign_task', 'snap_task', 'my_tasks', 'team_tasks', 'pending_signoff', 'payouts']);
  if (isAdminUser) {
    allowed = activityRegistry.getAll().filter((a) => !TASK_CODES.has(a.code));
  } else if (userDepts.length) {
    const seen = new Set();
    for (const name of userDepts) {
      const dept = await departmentsRepo.findByName(name);
      if (!dept) continue;
      for (const a of activityRegistry.filterByCodes(dept.allowed_activities)) {
        if (TASK_CODES.has(a.code)) continue;
        if (!seen.has(a.code)) {
          seen.add(a.code);
          allowed.push(a);
        }
      }
    }
  }
  try {
    const taskCodes = await taskFlow.visibleTaskActivityCodes(userId);
    for (const a of activityRegistry.filterByCodes(taskCodes)) {
      allowed.push(a);
    }
  } catch (e) {
    logger.warn(`renderHubSubmenu: taskFlow visibility failed: ${e.message}`);
  }
  // SSA-1 — same rule as the greeting grid (see buildGreetingMenuMarkup).
  try { require('../services/salesAccessService').adjustMenu(user, isAdminUser, allowed, activityRegistry); } catch (e) {
    logger.warn(`renderHubSubmenu: sales access scope failed: ${e.message}`);
  }
  // PAY-1 — same universal injection as the greeting menu, so the tile is
  // still there when the Finance hub is opened rather than vanishing one
  // level down.
  // REQ-1 — 📨 My Requests rides the same universal injection: anyone who
  // can raise a request can see where it stands.
  for (const a of activityRegistry.filterByCodes(['payments', 'my_requests'])) {
    if (!allowed.find((x) => x.code === a.code)) allowed.push(a);
  }
  // PRS-1 — same rule as the greeting grid: 🆕 Add Prospect for the people
  // who meet buyers.
  if (require('../services/prospectDoor').maySee(user)) {
    for (const a of activityRegistry.filterByCodes(['add_prospect'])) {
      if (!allowed.find((x) => x.code === a.code)) allowed.push(a);
    }
  }
  // TAG-1 — 🏪 Tag a Shop inside 👥 CRM too (see the greeting menu).
  for (const a of activityRegistry.filterByCodes(['tag_shop'])) {
    if (!allowed.find((x) => x.code === a.code)) allowed.push(a);
  }
  // A hub renders its visible child sub-hubs (each holding ≥1 allowed
  // activity) PLUS the activities that sit directly on it. Sub-hub tiles
  // re-enter this same handler via act:__hub__:<childId>.
  const childHubs = activityRegistry.getChildHubs(hubId)
    .filter((ch) => allowed.some((a) => a.hub === ch.id));
  const directSubs = allowed.filter((a) => a.hub === hubId);
  // NAV-3 — a door has no screen: the caller opens its activity (someone not
  // allowed it falls through to "No actions available", as before).
  if (hub.opens && directSubs.some((a) => a.code === hub.opens)) return 'door';

  if (!childHubs.length && !directSubs.length) {
    await bot.editMessageText(`${hub.icon} *${hub.label}*\n\n_No actions available in this section._`, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '⬅ Back', callback_data: 'act:__back__' }]] },
    }).catch(() => {});
    return;
  }

  const counts = {};   // SHT-1 — see the greeting grid: order is frozen, counts unused
  // Unified entry list: sub-hub tiles + direct actions, in registry order.
  const entries = [];
  for (const ch of childHubs) {
    const agg = allowed
      .filter((a) => a.hub === ch.id)
      .reduce((s, a) => s + (counts[a.code] || 0), 0);
    entries.push({ kind: 'hub', hub: ch, count: agg });
  }
  for (const a of directSubs) {
    entries.push({ kind: 'activity', activity: a, count: counts[a.code] || 0 });
  }
  // MNU-1 / audit D-3 — frozen for the same reason as the main grid: a
  // hub the user opens daily should present its actions in the same
  // places every time. Registry order, not usage order.

  const rows = [];
  for (let i = 0; i < entries.length; i += 2) {
    const row = [entryToButton(entries[i])];
    if (entries[i + 1]) row.push(entryToButton(entries[i + 1]));
    rows.push(row);
  }
  // Back goes to the parent module for a sub-hub, else to the greeting menu.
  if (hub.parent) {
    const parent = activityRegistry.getHub(hub.parent);
    rows.push([
      { text: `⬅ ${parent ? parent.label : 'Back'}`, callback_data: `act:__hub__:${hub.parent}` },
      { text: '🏠 Menu', callback_data: 'act:__back__' },
    ]);
  } else {
    rows.push([{ text: '⬅ Back', callback_data: 'act:__back__' }]);
  }

  // MNU-1 — hubs are navigation, so they render through the same funnel as
  // the greeting menu and More Options. With the flag off this is the exact
  // edit-with-send-fallback that shipped before.
  await renderMenuView(bot, {
    chatId, userId,
    markup: {
      text: `${hub.icon} *${hub.label}*\n\nPick an action:`,
      reply_markup: { inline_keyboard: rows },
    },
    view: `hub:${hubId}`,
    viewParams: { hub: hubId },
    tappedMessageId: messageId,
    callbackQuery,
  });
}

/**
 * Edit an existing message back to the greeting menu (used by ⬅ Back).
 */
async function renderGreetingMenuEdit(bot, chatId, messageId, userId, showAll = false, callbackQuery = null) {
  const markup = await buildGreetingMenuMarkup(userId, showAll, chatId);
  await renderMenuView(bot, {
    chatId, userId, markup,
    view: showAll ? 'main_menu.all' : 'main_menu',
    viewParams: { showAll: !!showAll },
    tappedMessageId: messageId, callbackQuery,
  });
}

/* ─── FUTURE-ONLY DATE PICKER ─── */

function buildDatePicker(callbackPrefix, monthOffset = 0) {
  // TIME-1 — anchor the grid on the LAGOS calendar day. `new Date()` reads
  // the server clock (UTC on Railway), so between midnight and 01:00 Lagos
  // the grid greyed out today and the "📅 Today" chip stored yesterday.
  const [_ty, _tm, _td] = todayInLagos().split('-').map(Number);
  const today = new Date(_ty, _tm - 1, _td);
  const viewDate = new Date(today.getFullYear(), today.getMonth() + monthOffset, 1);
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay = viewDate.getDay();
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

  const rows = [];
  rows.push([{ text: `◀️`, callback_data: `${callbackPrefix}nav:${monthOffset - 1}` },
    { text: `${monthNames[month]} ${year}`, callback_data: 'noop' },
    { text: `▶️`, callback_data: `${callbackPrefix}nav:${monthOffset + 1}` }]);
  rows.push(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => ({ text: d, callback_data: 'noop' })));

  let week = [];
  const mondayOffset = firstDay === 0 ? 6 : firstDay - 1;
  for (let i = 0; i < mondayOffset; i++) week.push({ text: ' ', callback_data: 'noop' });

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month, day);
    const isFuture = d >= new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (isFuture) {
      week.push({ text: String(day), callback_data: `${callbackPrefix}pick:${dateStr}` });
    } else {
      week.push({ text: `·`, callback_data: 'noop' });
    }
    if (week.length === 7) { rows.push(week); week = []; }
  }
  if (week.length) {
    while (week.length < 7) week.push({ text: ' ', callback_data: 'noop' });
    rows.push(week);
  }
  rows.push([{ text: '📅 Today', callback_data: `${callbackPrefix}pick:${todayInLagos()}` }]);
  return rows;
}

/* ─── TAPPABLE SUPPLY REQUEST FLOW (MULTI-ITEM CART) ─── */

function getCartQtyForDesignShade(cart, design, shade) {
  const entry = (cart || []).find((c) => c.design === design && c.shade === shade);
  return entry ? entry.quantity : 0;
}

function getCartQtyForDesign(cart, design) {
  return (cart || []).filter((c) => c.design === design).reduce((s, c) => s + c.quantity, 0);
}

/**
 * SRF-CAT — sentinel for the "Others" category chip (designs with no
 * design_category stamped yet). Kept short: callback_data is 64-byte capped.
 */
const SUPPLY_OTHERS_CATEGORY = '__others__';

/**
 * SRF-CAT — does a design belong to the supply-flow category filter?
 * Empty/absent filter matches everything (step skipped or legacy session).
 * @param {string} design Design number.
 * @param {string} category Canonical label or SUPPLY_OTHERS_CATEGORY.
 * @returns {boolean} True when the design passes the filter.
 */
function matchesSupplyCategory(design, category) {
  if (!category) return true;
  const cat = designCategoriesRepo.categoryOfSync(design);
  if (category === SUPPLY_OTHERS_CATEGORY) return !cat;
  return String(cat).toLowerCase() === String(category).toLowerCase();
}

/** SRF-CAT — human label for a session category value ('' when unset). */
function supplyCategoryLabel(category) {
  if (!category) return '';
  return category === SUPPLY_OTHERS_CATEGORY ? 'Others' : String(category);
}

async function getAdjustedAvailability(warehouse, cart, arrivalBatch = null, category = null) {
  const all = await inventoryRepository.getAll();
  // SRF-CAT — make sure the design→category snapshot is fresh before the
  // sync lookups below (no-op within its 60 s TTL).
  if (category) await designCategoriesRepo.getMap();
  // ARRIVAL-BATCH C1 — when a container is selected upstream, restrict
  // availability to that batch. UNLABELLED_BATCH matches rows whose
  // arrival_batch is still empty (pre-backfill). null = all containers.
  const ab = arrivalBatch ? String(arrivalBatch).toUpperCase() : null;
  const isUnlabelled = ab === String(inventoryRepository.UNLABELLED_BATCH).toUpperCase();
  const available = all.filter((r) => {
    if (r.warehouse !== warehouse || r.status !== 'available') return false;
    if (category && !matchesSupplyCategory(r.design, category)) return false;
    if (!ab) return true;
    const rab = (r.arrivalBatch || '').toUpperCase();
    return isUnlabelled ? rab === '' : rab === ab;
  });
  const designMap = new Map();
  for (const r of available) {
    const key = `${r.design}||${r.shade || 'DEFAULT'}`;
    if (!designMap.has(key)) designMap.set(key, { design: r.design, shade: r.shade || 'DEFAULT', pkgs: new Set(), pkgThans: new Map(), pkgValues: new Map(), pkgRows: new Map(), productType: r.productType || 'fabric' });
    const entry = designMap.get(key);
    entry.pkgs.add(r.packageNo);
    // TV-1 — each Inventory row is one than; track per-bale than counts so
    // than-visibility warehouses can list subunit availability.
    entry.pkgThans.set(r.packageNo, (entry.pkgThans.get(r.packageNo) || 0) + 1);
    // TV-9b — the rows themselves, so a than-selling store can count them
    // closed-bale B / opened-bale t (same sheet order as pkgThans).
    if (!entry.pkgRows.has(r.packageNo)) entry.pkgRows.set(r.packageNo, []);
    entry.pkgRows.get(r.packageNo).push(r);
    // WH-SUM — per-bale stock value (yards × price) for the admin-only
    // warehouse header summary.
    entry.pkgValues.set(r.packageNo, (entry.pkgValues.get(r.packageNo) || 0) + (r.yards || 0) * (r.pricePerYard || 0));
  }
  const result = [];
  for (const [, entry] of designMap) {
    const inCart = getCartQtyForDesignShade(cart, entry.design, entry.shade);
    const remaining = entry.pkgs.size - inCart;
    if (remaining > 0) {
      // TV-1 — thans of the remaining bales, assuming the cart consumes
      // bales in sheet order (exact whenever the cart is empty).
      const sizes = Array.from(entry.pkgThans.values());
      const skip = inCart > 0 ? inCart : 0;
      const availThans = sizes.slice(skip).reduce((a, b) => a + b, 0);
      const availValue = Array.from(entry.pkgValues.values()).slice(skip).reduce((a, b) => a + b, 0);
      const availRows = Array.from(entry.pkgRows.values()).slice(skip).flat();
      result.push({ design: entry.design, shade: entry.shade, availPkgs: remaining, availThans, availRows, availValue, productType: entry.productType });
    }
  }
  return result;
}

/**
 * SEC — the warehouses a user may supply from: their marketing-group pin
 * when set, else their assigned warehouses. Admins return [] (= unscoped,
 * the existing "no filter" convention). Used both when the flow starts and
 * when a callback REBUILDS an expired session, so a replayed srf_wh:/srf_ct:
 * can't hand someone another warehouse's stock view.
 * @param {string} userId
 * @returns {Promise<string[]>}
 */
async function supplyScopeWarehouses(userId) {
  if (config.access.adminIds.includes(String(userId))) return [];
  const user = await usersRepository.findByUserId(userId);
  const groupWhs = await marketerOverlay.getGroupWarehouses(user, false);
  return groupWhs.length ? groupWhs : ((user && user.warehouses) || []);
}

async function startSupplyRequestFlow(bot, chatId, userId, menuMessageId = null) {
  const user = await usersRepository.findByUserId(userId);
  // MG-1: marketers are pinned to their marketing group's warehouse(s)
  // (spec: marketing-group-catalog.md §4.1). For non-marketers, admins,
  // or when the master flag is off, getGroupWarehouses returns [] and
  // we fall through to the existing user.warehouses path unchanged.
  const isAdminUser = config.access.adminIds.includes(userId);
  const groupWhs = await marketerOverlay.getGroupWarehouses(user, isAdminUser);
  const scopeWarehouses = groupWhs.length
    ? groupWhs
    : (user && user.warehouses.length ? user.warehouses : []);

  // Non-admins with no assigned warehouse can't supply.
  if (!scopeWarehouses.length && !isAdminUser) {
    await bot.sendMessage(chatId, '⚠️ You have no warehouses assigned. Ask your admin to assign you.');
    return;
  }

  // SRF-5 (owner, 15/17-Oct-2026: "Is there any chance of minimising the
  // drill-down steps?") — the flow opens on the STORE with every container
  // and category in. Container and category survive as two filter chips on
  // the design screen (srf_fc:*), never as steps. Overrules the CAT-C1
  // container-first default and the SRF-CAT category step.
  const warehouses = await getSupplyWarehouses('', scopeWarehouses);
  if (!warehouses.length) {
    await bot.sendMessage(chatId, scopeWarehouses.length
      ? '⚠️ No available stock in your warehouse(s).'
      : '⚠️ No available stock in inventory.');
    return;
  }

  // SHP-2b — the set below writes straight over any live supply session,
  // and neither set() nor clear() enqueues a janitor snapshot, so a photo
  // left by the previous request (its live preview, its "in cart" record,
  // a CAT-P1 album) would sit in the chat for good. Take it down first.
  // Scoped to a prior SUPPLY flow: another flow's preview is not ours.
  const priorSession = sessionStore.get(userId);
  if (priorSession && priorSession.type === 'supply_req_flow') {
    await clearDesignPreview(bot, chatId, userId);
    await disposeAux(bot, chatId, userId);
  }
  sessionStore.set(userId, {
    type: 'supply_req_flow',
    step: 'warehouse',
    arrivalBatch: '',
    cart: [],
    _scopeWarehouses: scopeWarehouses,
    // NAV-3 — opened from the menu, the store (or design) screen REPLACES the
    // tapped menu message instead of landing under it (§15: navigation edits).
    flowMessageId: menuMessageId || null,
  });
  await proceedAfterContainer(bot, chatId, userId);
}

/**
 * CV-1/CV-2 — who may see ₦ container values: ONLY Railway env ADMIN_IDS
 * (owner mandate 13-Jul-2026, narrowed 07-Oct-2026: the finance seat is a
 * payment-only seat and no longer sees them). Deliberately NOT
 * auth.isAdmin(): sheet-promoted admins are excluded until the owner adds
 * them to the env list.
 */
function canSeeContainerValues(userId) {
  return config.access.adminIds.includes(String(userId));
}

/**
 * Distinct warehouses (within the user's scope) that have AVAILABLE stock in
 * the given arrival batch. UNLABELLED_BATCH matches rows with an empty
 * arrival_batch (pre-backfill). SRF-CAT: optionally restricted to one
 * design category.
 */
async function getSupplyWarehouses(arrivalBatch, scopeWarehouses, category = null) {
  const all = await inventoryRepository.getAll();
  if (category) await designCategoriesRepo.getMap();
  const scope = new Set((scopeWarehouses || []).map((w) => String(w).toLowerCase()));
  const ab = arrivalBatch ? String(arrivalBatch).toUpperCase() : null;
  const isUnlabelled = ab === String(inventoryRepository.UNLABELLED_BATCH).toUpperCase();
  const set = new Set();
  for (const r of all) {
    if (r.status !== 'available') continue;
    const rab = (r.arrivalBatch || '').toUpperCase();
    if (ab && (isUnlabelled ? rab !== '' : rab !== ab)) continue;
    if (scope.size && !scope.has(String(r.warehouse || '').toLowerCase())) continue;
    if (category && !matchesSupplyCategory(r.design, category)) continue;
    if (r.warehouse) set.add(r.warehouse);
  }
  return Array.from(set).sort();
}

/**
 * SRF-CAT — categories with AVAILABLE stock in the chosen container within
 * the user's warehouse scope. Bale counts are distinct packageNos. Order:
 * DEFAULT_CATEGORIES first (owner's canonical order), extras alphabetically,
 * "Others" (uncategorized designs) last.
 * @returns {Promise<Array<{category: string, label: string, bales: number}>>}
 */
async function getSupplyCategories(arrivalBatch, scopeWarehouses) {
  const all = await inventoryRepository.getAll();
  await designCategoriesRepo.getMap();
  const scope = new Set((scopeWarehouses || []).map((w) => String(w).toLowerCase()));
  const ab = arrivalBatch ? String(arrivalBatch).toUpperCase() : null;
  const isUnlabelled = ab === String(inventoryRepository.UNLABELLED_BATCH).toUpperCase();
  const baleSets = new Map(); // label ('' = Others) -> Set of warehouse||packageNo
  // CV-1 — yards + selling value per category (value rendered admin-only).
  const totals = new Map(); // label -> { yards, value }
  for (const r of all) {
    if (r.status !== 'available') continue;
    const rab = (r.arrivalBatch || '').toUpperCase();
    if (ab && (isUnlabelled ? rab !== '' : rab !== ab)) continue;
    if (scope.size && !scope.has(String(r.warehouse || '').toLowerCase())) continue;
    const cat = designCategoriesRepo.categoryOfSync(r.design) || '';
    if (!baleSets.has(cat)) baleSets.set(cat, new Set());
    baleSets.get(cat).add(`${r.warehouse}||${r.packageNo}`);
    if (!totals.has(cat)) totals.set(cat, { yards: 0, value: 0 });
    const t = totals.get(cat);
    t.yards += r.yards || 0;
    t.value += (r.pricePerYard || 0) * (r.yards || 0);
  }
  const defaults = designCategoriesRepo.DEFAULT_CATEGORIES.map((c) => c.toLowerCase());
  const labels = Array.from(baleSets.keys()).filter((c) => c !== '');
  labels.sort((a, b) => {
    const ia = defaults.indexOf(a.toLowerCase());
    const ib = defaults.indexOf(b.toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  const result = labels.map((c) => ({
    category: c, label: c, bales: baleSets.get(c).size,
    yards: (totals.get(c) || {}).yards || 0, value: (totals.get(c) || {}).value || 0,
  }));
  if (baleSets.has('')) {
    result.push({
      category: SUPPLY_OTHERS_CATEGORY, label: 'Others', bales: baleSets.get('').size,
      yards: (totals.get('') || {}).yards || 0, value: (totals.get('') || {}).value || 0,
    });
  }
  return result;
}

/**
 * SRF-5 — the two filters that replaced the container and category STEPS:
 * one card, redrawn in place of the design picker, listing the containers
 * (or categories) with stock at THIS store, the live choice ticked, `All`
 * first. The per-container yards/value block that used to open the flow
 * (CV-1, admins only) lives here now.
 * @param {'ct'|'cg'} kind
 */
async function showSupplyFilterPicker(bot, chatId, userId, kind) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'supply_req_flow' || !session.warehouse) return;
  const warehouse = session.warehouse;
  const safe = (v) => String(v).replace(/[*_`[\]]/g, '\\$&');
  const catLabel = supplyCategoryLabel(session.category);
  const head = `🏭 *${safe(warehouse)}* · 🚢 ${session.arrivalBatch ? safe(session.arrivalBatch) : 'All containers'}`
    + (catLabel ? ` · ${safe(catLabel)}` : '');
  const rows = [];
  let body = '';
  if (kind === 'ct') {
    const list = await inventoryRepository.getArrivalBatches({ warehouse });
    if (canSeeContainerValues(userId) && list.length) {
      const sumYards = list.reduce((a, c) => a + (c.yards || 0), 0);
      const sumValue = list.reduce((a, c) => a + (c.value || 0), 0);
      body += `\n💰 *Total: ${fmtQty(sumYards)} yds · ${money.sale(sumValue)}*\n`
        + list.map((c) => `· ${safe(c.label)}: ${fmtQty(c.yards || 0)} yds · ${money.sale(c.value || 0)}`).join('\n');
    }
    const cur = String(session.arrivalBatch || '').toUpperCase();
    rows.push([{ text: `🌐 All${cur ? '' : ' ✓'}`, callback_data: 'srf_ct:*' }]);
    const chip = (c) => ({
      text: `🚢 ${c.label} (${c.bales} bls · ${c.thans} thans)${String(c.batch).toUpperCase() === cur ? ' ✓' : ''}`,
      callback_data: `srf_ct:${c.batch}`,
    });
    for (let i = 0; i < list.length; i += 2) {
      const row = [chip(list[i])];
      if (list[i + 1]) row.push(chip(list[i + 1]));
      rows.push(row);
    }
    body += '\n\nWhich container?';
  } else {
    const list = await getSupplyCategories(session.arrivalBatch, [warehouse]);
    rows.push([{ text: `All${session.category ? '' : ' ✓'}`, callback_data: 'srf_cg:*' }]);
    const chip = (c) => ({
      text: `${c.category === SUPPLY_OTHERS_CATEGORY ? '📦' : designCategoriesRepo.iconFor(c.label)} ${c.label} (${c.bales} bls)${c.category === session.category ? ' ✓' : ''}`,
      callback_data: `srf_cg:${c.category.slice(0, 55)}`,
    });
    for (let i = 0; i < list.length; i += 2) {
      const row = [chip(list[i])];
      if (list[i + 1]) row.push(chip(list[i + 1]));
      rows.push(row);
    }
    body += '\n\nWhich category?';
  }
  rows.push([{ text: '⬅️ Back to designs', callback_data: 'srf_back:design' }]);
  await editOrSendAnchored(bot, chatId, userId, `${head}${body}`, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

/**
 * The STORE step (SRF-5: the first screen). Auto-skips to the design picker
 * when exactly one warehouse has matching stock, otherwise renders one chip
 * per store carrying what it holds (rule-6c labeller, summed over the
 * containers and categories in play — all of them from the tile).
 */
async function proceedAfterContainer(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const warehouses = await getSupplyWarehouses(session.arrivalBatch, session._scopeWarehouses, session.category);
  if (!warehouses.length) {
    await editOrSendAnchored(bot, chatId, userId, '⚠️ No available stock in this container.', { parse_mode: 'Markdown' });
    return;
  }
  if (warehouses.length === 1) {
    session.warehouse = warehouses[0];
    session.multiWarehouse = false;
    session.step = 'design';
    sessionStore.set(userId, session);
    await showDesignsForWarehouse(bot, chatId, userId, warehouses[0], session.flowMessageId);
    return;
  }
  session.multiWarehouse = true;
  session.step = 'warehouse';
  sessionStore.set(userId, session);
  // SRF-5 — what each store holds, in the one quantity grammar.
  const all = await inventoryRepository.getAll();
  const qty = await unitDisplayService.createQtyLabeller(all);
  const ab = session.arrivalBatch ? String(session.arrivalBatch).toUpperCase() : null;
  const isUnlabelled = ab === String(inventoryRepository.UNLABELLED_BATCH).toUpperCase();
  const listed = new Set(warehouses);
  const inPlay = all.filter((r) => {
    if (r.status !== 'available' || !listed.has(r.warehouse)) return false;
    if (session.category && !matchesSupplyCategory(r.design, session.category)) return false;
    if (!ab) return true;
    const rab = (r.arrivalBatch || '').toUpperCase();
    return isUnlabelled ? rab === '' : rab === ab;
  });
  // TV-9 — a store's holding: closed bale = B, opened bale = t (Kano too);
  // the Total below is the SUM of these chips.
  const held = { bales: 0, thans: 0 };
  const removedWh = await require('../services/warehouseRegistry').removedSet('lenient'); // WH-R1 — a removed store is marked, never hidden
  const rows = warehouses.map((w) => {
    const c = qty.count(inPlay.filter((r) => r.warehouse === w), { holding: true });
    held.bales += c.bales; held.thans += c.thans;
    return [{ text: `🏭 ${w} · ${unitDisplayService.formatCounts({ ...c, empty: '0B' })}${require('../services/warehouseRegistry').markIn(removedWh, w)}`, callback_data: `srf_wh:${w}` }];
  });
  rows.push([{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]);
  const safe = (v) => String(v).replace(/[*_`[\]]/g, '\\$&');
  const catLabel = supplyCategoryLabel(session.category);
  const ctLine = session.arrivalBatch ? `\n🚢 Container: *${safe(session.arrivalBatch)}*` : '';
  const catLine = catLabel
    ? `\n${session.category === SUPPLY_OTHERS_CATEGORY ? '📦' : designCategoriesRepo.iconFor(catLabel)} Category: *${safe(catLabel)}*`
    : '';
  const yards = inPlay.reduce((a, r) => a + (Number(r.yards) || 0), 0);
  await editOrSendAnchored(bot, chatId, userId,
    `📦 *Supply Request*${ctLine}${catLine}\nTotal: ${unitDisplayService.formatCounts({ ...held, empty: '0B' })} · ${fmtQty(yards)} yds\n\nSelect warehouse:`, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

/**
 * TV-6 — grnId → receiving-warehouse map for opening attribution
 * (bale → grnId → GoodsReceipts.warehouse). Best-effort: an unreachable
 * GoodsReceipts sheet degrades to null — every row then falls back to its
 * CURRENT warehouse (the legacy attribution) instead of blocking the
 * display-only browse.
 */
async function loadGrnWarehouseMap() {
  try {
    const grns = await goodsReceiptsRepository.getAll();
    return new Map(grns.map((g) => [g.grn_id, g.warehouse]));
  } catch (_) {
    return null;
  }
}

async function showDesignsForWarehouse(bot, chatId, userId, warehouse, messageId = null) {
  const session = sessionStore.get(userId);
  const cart = session ? session.cart || [] : [];
  const avail = await getAdjustedAvailability(warehouse, cart, session && session.arrivalBatch, session && session.category);

  const designAgg = new Map();
  let detectedType = 'fabric';
  for (const a of avail) {
    if (!designAgg.has(a.design)) designAgg.set(a.design, { design: a.design, totalPkgs: 0, totalThans: 0, rows: [] });
    designAgg.get(a.design).totalPkgs += a.availPkgs;
    designAgg.get(a.design).totalThans += a.availThans || 0;
    designAgg.get(a.design).rows.push(...(a.availRows || []));
    if (a.productType) detectedType = a.productType;
  }
  const designs = Array.from(designAgg.values()).sort((a, b) => b.totalPkgs - a.totalPkgs);

  if (!designs.length) {
    if (cart.length) {
      await bot.sendMessage(chatId, '⚠️ All available stock is already in your cart.');
      await showCartSummary(bot, chatId, userId);
    } else {
      await editOrSend(bot, chatId, messageId, `⚠️ No available stock in warehouse *${warehouse}*.`, { parse_mode: 'Markdown' });
    }
    return;
  }

  if (session && session.type === 'supply_req_flow') {
    session.step = 'design';
    session.productType = detectedType;
    sessionStore.set(userId, session);
  }

  // TV-1 — warehouses flagged in Settings list stock by than (subunit),
  // not bale. Display-only: selection + cart semantics stay in bales.
  const useThans = await unitDisplayService.isThanVisibilityWarehouse(warehouse);
  // TV-6 — GRN-anchored stock model (replaces the TV-4/5 opening-everywhere
  // semantics): opening@W = bales GRN-received at W (bale→grnId→
  // GoodsReceipts.warehouse; legacy rows with no grnId count at their
  // CURRENT warehouse), so a transferred-away bale stays in its source's
  // opening. in_transit rows are excluded from remaining AND opening
  // everywhere but surface as the DESTINATION's 🚚 incoming bucket. Designs
  // with 0 remaining but opening history stay TAPPABLE, appended after the
  // in-stock designs (numeric-aware order — TV-4/5 behavior).
  const allRows = await inventoryRepository.getAll();
  const model = aggregateStockModel(allRows, {
    warehouse,
    arrivalBatch: session && session.arrivalBatch,
    unlabelledBatch: inventoryRepository.UNLABELLED_BATCH,
    designMatch: (d) => matchesSupplyCategory(d, session && session.category),
    grnWarehouseById: await loadGrnWarehouseMap(),
    keepRows: useThans,
  });
  // TV-9b — a than-selling store counts closed bales B, opened bales t
  // (remaining) and whole received bales B (opening); one roster per render.
  const roster = useThans ? unitDisplayService.buildBaleRoster(allRows) : null;
  const opening = model.opening;
  {
    const inStock = new Set(designs.map((d) => String(d.design)));
    const soldOut = Array.from(opening.designs.keys())
      .filter((d) => !inStock.has(d))
      .sort(cmpNumericAware)
      .map((d) => ({ design: d, totalPkgs: 0, totalThans: 0, rows: [] }));
    designs.push(...soldOut);
  }
  // TV-6 — the "remaining / opening" pair renders ONLY where intake exists
  // (GRN-attributed or legacy). A design with no opening here (transferred-
  // in stock) lists remaining-only in the warehouse's display unit: spaced
  // TV-3 "NB = Mt" (than-visible) / "NB" (bales-only).
  const designTag = (d) => {
    const rem = { bales: d.totalPkgs, thans: d.totalThans };
    const open = opening.designs.get(String(d.design));
    if (useThans) return unitDisplayService.formatHoldingPair(d.rows, open ? open.rows : null, roster);
    if (!open) return `${rem.bales}B`;
    return unitDisplayService.formatRemainingOpeningBales(rem, open);
  };
  const MAX_VISIBLE = 8;
  const page = (session && session.designPage) || 0;
  const start = page * MAX_VISIBLE;
  const visible = designs.slice(start, start + MAX_VISIBLE);
  const rows = [];
  // SRF-5 — the two filters that replaced the container and category steps:
  // a chip only when there is a choice at this store (or one is active).
  const filterRow = [];
  if (session && session.type === 'supply_req_flow') {
    try {
      const cts = await inventoryRepository.getArrivalBatches({ warehouse });
      if (cts.length > 1 || session.arrivalBatch) filterRow.push({ text: `🚢 ${session.arrivalBatch || 'Container'} ▾`, callback_data: 'srf_fc:ct' });
      const cats = await getSupplyCategories(session.arrivalBatch, [warehouse]);
      const catPick = supplyCategoryLabel(session.category);
      if (cats.length > 1 || catPick) filterRow.push({ text: `🏷 ${catPick || 'Category'} ▾`, callback_data: 'srf_fc:cg' });
    } catch (_) { /* the filters are a convenience; the list stands without them */ }
  }
  if (filterRow.length) rows.push(filterRow);
  // TV-6 — incoming transit bucket: bales dispatched TO this warehouse
  // (status in_transit) get a tappable card button at the TOP of the design
  // list. Display-only; receiving still happens via the transfer flow.
  if (model.incoming.totals.thans > 0) {
    const transitLabel = useThans
      ? unitDisplayService.formatBalesThans(model.incoming.totals)
      : `${model.incoming.totals.bales}B`;
    rows.push([{ text: `🚚 In transit (${transitLabel})`, callback_data: 'srf_tl:show' }]);
  }
  // TV-4b/TV-5 — EVERY warehouse lists ONE design per row (full width) so
  // the "remaining / opening" pair never clips mid-figure. If a composed
  // label would still overflow (>34 chars), the button carries the bare
  // design name and the pair moves into a body line above the keyboard.
  const OVERFLOW_LABEL_MAX = 34;
  const overflowLines = [];
  for (const d of visible) {
    const tag = designTag(d);
    const label = `${d.design} (${tag})`;
    if (label.length > OVERFLOW_LABEL_MAX) {
      overflowLines.push(`${String(d.design).replace(/[*_`[\]]/g, '\\$&')}: ${tag}`);
      rows.push([{ text: `${d.design}`, callback_data: `srf_dg:${d.design}` }]);
    } else {
      rows.push([{ text: label, callback_data: `srf_dg:${d.design}` }]);
    }
  }
  const nav = [];
  if (page > 0) nav.push({ text: '⬅️ Prev', callback_data: 'srf_dgpg:prev' });
  if (start + MAX_VISIBLE < designs.length) nav.push({ text: `More (${designs.length - start - MAX_VISIBLE}) ➡️`, callback_data: 'srf_dgpg:next' });
  if (nav.length) rows.push(nav);
  // Navigation footer: the design picker is reachable as the first
  // interactive step (single-warehouse user), after picking a warehouse
  // (multi-warehouse), or via "Add More" with items already in the cart.
  // Offer the right "back" target for each case and always a Cancel so the
  // user is never stranded on a one-way screen.
  const backRow = [];
  if (cart.length) {
    backRow.push({ text: '⬅️ Back to cart', callback_data: 'srf_back:cart' });
  } else if (session && session.multiWarehouse) {
    backRow.push({ text: '⬅️ Back to warehouses', callback_data: 'srf_back:warehouse' });
  } else {
    // SRF-5 — a single-store seller starts here: the way back is the menu.
    backRow.push({ text: '🏠 Back to menu', callback_data: 'act:__back__' });
  }
  backRow.push({ text: '❌ Cancel', callback_data: 'srf_cart:cancel' });
  rows.push(backRow);
  // CART-PEEK — the block replaces the bare "🛒 N in cart" count.
  const cartNote = cartPeek(session);
  const pageNote = designs.length > MAX_VISIBLE ? ` (${start + 1}–${Math.min(start + MAX_VISIBLE, designs.length)} of ${designs.length})` : '';
  // WH-SUM — warehouse totals under the header: unit total for everyone.
  // TV-6: intake warehouses (any GRN-attributed or legacy opening) keep the
  // "remaining / opening" pair (TV-4/TV-4b "59B=255t / 80B=340t" on TV-1
  // warehouses, TV-5 bales-only "59B / 80B" elsewhere); purely transfer-fed
  // warehouses show remaining-only ("59B = 255t" / "59B"). Stock value
  // admin-only (unchanged: computed from AVAILABLE rows only).
  const totalBalesAll = avail.reduce((s, a) => s + a.availPkgs, 0);
  const totalThansAll = avail.reduce((s, a) => s + (a.availThans || 0), 0);
  const remTotals = { bales: totalBalesAll, thans: totalThansAll };
  // UX-2 (item 4) — one fact per line: the pair carries its own legend
  // (TV-4/TV-5, only where a pair shows), the value sits on its own line
  // and only when there is one (a bare "💰 0" said nothing).
  let summaryNote;
  if (useThans) {
    // TV-9b — closed bales B + opened bales' thans t, over every row the
    // design chips count (so the header and the chips agree).
    const remRows = avail.flatMap((a) => a.availRows || []);
    summaryNote = `\n📊 ${unitDisplayService.formatHoldingPair(remRows, model.hasOpening ? opening.totals.rows : null, roster)}`;
    if (model.hasOpening) summaryNote += ' _(remaining / opening)_';
  } else if (model.hasOpening) {
    summaryNote = `\n📊 ${unitDisplayService.formatRemainingOpeningBales(remTotals, opening.totals)}`;
    summaryNote += ' _(remaining / opening)_';
  } else {
    summaryNote = `\n📊 ${remTotals.bales}B`;
  }
  if (config.access.adminIds.includes(String(userId))) {
    const totalValue = avail.reduce((s, a) => s + (a.availValue || 0), 0);
    if (totalValue > 0) summaryNote += `\n💰 ${money.sale(totalValue)}`;
  }
  const resolvedMsgId = messageId || (session && session.flowMessageId) || null;
  // SRF-CAT — surface the active category filter in the header so the user
  // always knows which slice of the warehouse they are browsing.
  const catLabel = supplyCategoryLabel(session && session.category);
  const catNote = catLabel ? ` · ${catLabel.replace(/[*_`[\]]/g, '\\$&')}` : '';
  // TV-4b: overflowing labels park their pair here in the body (wraps,
  // never truncates), one line per design, under the prompt.
  const overflowNote = overflowLines.length ? `\n${overflowLines.join('\n')}` : '';
  // SRF-5 — which containers the list covers (the filter's live state).
  const ctNote = session && session.type === 'supply_req_flow'
    ? ` · 🚢 ${session.arrivalBatch ? String(session.arrivalBatch).replace(/[*_`[\]]/g, '\\$&') : 'All containers'}`
    : '';
  const sent = await editOrSend(bot, chatId, resolvedMsgId,
    `🏭 *${warehouse}*${ctNote}${catNote}${summaryNote}${cartNote}\n\nSelect design${pageNote}:${overflowNote}`, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
  // Capture flow-scoped message id on first render so later pickers can edit in place.
  if (session && session.type === 'supply_req_flow' && !session.flowMessageId && sent && sent.message_id) {
    session.flowMessageId = sent.message_id;
    sessionStore.set(userId, session);
  }
}

/**
 * TV-6 — incoming in-transit card for a warehouse: bales dispatched TO it
 * (status in_transit; transfer dispatch stamps the destination on the row)
 * listed by design, scoped to the session's container/category slice.
 * Display-only — receiving is still confirmed via the transfer flow.
 */
async function showTransitList(bot, chatId, userId, warehouse) {
  const session = sessionStore.get(userId);
  const useThans = await unitDisplayService.isThanVisibilityWarehouse(warehouse);
  const model = aggregateStockModel(await inventoryRepository.getAll(), {
    warehouse,
    arrivalBatch: session && session.arrivalBatch,
    unlabelledBatch: inventoryRepository.UNLABELLED_BATCH,
    designMatch: (d) => matchesSupplyCategory(d, session && session.category),
  });
  const entries = Array.from(model.incoming.designs, ([design, counts]) => ({ design, ...counts }))
    .sort((a, b) => cmpNumericAware(a.design, b.design));
  const fmtIn = (c) => (useThans ? unitDisplayService.formatBalesThans(c) : `${c.bales}B`);
  const body = entries.length
    ? entries.map((e) => `🧵 ${String(e.design).replace(/[*_`[\]]/g, '\\$&')} — ${fmtIn(e)} (dispatched, awaiting receipt)`).join('\n')
    : '_Nothing in transit right now._';
  await editOrSendAnchored(bot, chatId, userId,
    `🚚 *In transit → ${warehouse}*\n\n${body}\n\n_Receiving is confirmed via the transfer flow._`, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [[{ text: '⬅️ Back to designs', callback_data: 'srf_back:design' }]] },
  });
}

async function showShadesForDesign(bot, chatId, userId, design, warehouse) {
  const session = sessionStore.get(userId);
  const cart = session ? session.cart || [] : [];
  const avail = await getAdjustedAvailability(warehouse, cart, session && session.arrivalBatch, session && session.category);
  const shades = avail.filter((a) => a.design === design).sort((a, b) => b.availPkgs - a.availPkgs);
  const labels = await productTypesRepo.getLabels(session?.productType || 'fabric');

  // Always start fresh: any prior preview/combo from another design is
  // stale once we render a new shade picker. SHP-1 — except when coming
  // BACK from a morphed shade photo of this same design: that combo is kept
  // so Path A can morph it back to the swatch page (one message).
  const shpOn = await require('../services/shadePhotoPresenter').isEnabled();
  const keepForMorph = !!(shpOn && session && session.previewMessageId && session.previewIsPhoto
    && session.currentDesign === design);
  if (!keepForMorph) await clearDesignPreview(bot, chatId, userId);

  // TV-1/TV-3/TV-4/TV-5 — shade availability renders in the warehouse's own
  // display unit. TV-6 (GRN-anchored): the "remaining / opening" pair
  // (TV-4b compact — than-visible "1 - cream (2B=5t / 4B=10t)", bales-only
  // "1 - cream (2B / 4B)") shows only for shades with opening HERE, i.e.
  // GRN-received at this warehouse (bale→grnId→GRN.warehouse) or legacy
  // rows (no grnId) currently here; in_transit rows are excluded. Shades
  // with no opening (transferred-in stock) list remaining-only. Fully-sold
  // shades stay on screen as "(0B=0t / NB=Mt)" / "(0B / NB)" info buttons
  // (their taps land on the sold-out guard in showQuantityPicker, never an
  // addable line), which also keeps fully-sold DESIGNS renderable instead
  // of dead-ending. Display-only: callback payloads, quantity picking and
  // the cart stay in bales.
  const useThans = await unitDisplayService.isThanVisibilityWarehouse(warehouse);
  const allRows = await inventoryRepository.getAll();
  const model = aggregateStockModel(allRows, {
    warehouse,
    arrivalBatch: session && session.arrivalBatch,
    unlabelledBatch: inventoryRepository.UNLABELLED_BATCH,
    designMatch: (d) => matchesSupplyCategory(d, session && session.category),
    grnWarehouseById: await loadGrnWarehouseMap(),
    keepRows: useThans && shades.length !== 1, // TV-9b review — a single shade jumps to the quantity card and never reads them
  });
  // Map<shadeKey, {bales, thans}> for this design
  const openShades = model.opening.shades.get(String(design)) || new Map();
  const inStock = new Set(shades.map((s) => String(s.shade)));
  const soldOutShades = Array.from(openShades.keys())
    .filter((sh) => !inStock.has(sh))
    .sort(cmpNumericAware)
    .map((sh) => ({ design, shade: sh, availPkgs: 0, availThans: 0, availRows: [] }));

  if (!shades.length && !soldOutShades.length) {
    await editOrSendAnchored(bot, chatId, userId, `⚠️ No remaining stock for ${design} in ${warehouse}.`, {});
    if (cart.length) await showCartSummary(bot, chatId, userId);
    return;
  }

  // Load the catalog asset (if any) BEFORE the single-shade branch so
  // we can stamp the shade name onto the session no matter which path
  // we take. The shade name persists into every subsequent step
  // (quantity picker, cart, customer, …, admin notification) so the
  // user can still tell which color they picked once the photo bubble
  // is gone.
  let asset = null;
  let nameMap;
  try {
    asset = await designAssetsRepo.findActive(design);
    nameMap = buildShadeNameMap(asset);
  } catch (_) {
    nameMap = new Map();
  }

  if (shades.length === 1) {
    const s = shades[0];
    if (session && session.type === 'supply_req_flow') {
      session.currentDesign = design;
      session.currentShade = s.shade;
      session.currentShadeName = nameMap.get(String(s.shade)) || '';
      session.currentAvailPkgs = s.availPkgs;
      // Drives the quantity picker to show the catalog photo AND a
      // "Back to designs" button (there is no shade step to return to).
      session.singleShadeDesign = true;
      session.step = 'quantity';
      sessionStore.set(userId, session);
    }
    await showQuantityPicker(bot, chatId, userId, design, s.shade, warehouse, s.availPkgs, labels);
    return;
  }

  if (session && session.type === 'supply_req_flow') {
    session.currentDesign = design;
    session.singleShadeDesign = false;
    session.step = 'shade';
    sessionStore.set(userId, session);
  }
  const unit = {
    singular: labels.container_label.toLowerCase(),
    plural: productTypesRepo.pluralize(labels.container_label, 2).toLowerCase(),
  };
  // TV-4/TV-5 — in-stock shades first (availPkgs desc, as before),
  // fully-sold shades appended after as info buttons — on EVERY warehouse.
  const listedShades = [...shades, ...soldOutShades];
  // TV-9b — one roster per render for a than-selling store's chips (built after the single-shade jump).
  const roster = useThans ? unitDisplayService.buildBaleRoster(allRows) : null;
  const shadeTag = (s) => {
    const rem = { bales: s.availPkgs, thans: s.availThans || 0 };
    const open = openShades.get(String(s.shade));
    // TV-9b — a than-selling store: closed bale B, opened bale t; one shade
    // of a multi-colour bale received is its thans ("1t / 1t").
    if (useThans) return unitDisplayService.formatHoldingPair(s.availRows || [], open ? open.rows : null, roster);
    // TV-6 — no opening attribution here → remaining-only (no pair).
    if (!open) return `${rem.bales}B`;
    return unitDisplayService.formatRemainingOpeningBales(rem, open);
  };
  // TV-4b/TV-5 — pair-carrying shade buttons render ONE per row (full
  // width) so the "remaining / opening" pair never clips. A composed label
  // still over 34 chars drops the pair from the button (bare shade only)
  // and parks it as a body line above the keyboard — on EVERY warehouse.
  const OVERFLOW_LABEL_MAX = 34;
  const overflowLines = [];
  const rows = listedShades.map((s) => {
    const head = buildShadeLabel(s.shade, nameMap);
    const tag = shadeTag(s);
    const full = buildShadeLabel(s.shade, nameMap, tag);
    const overflowed = full.length > OVERFLOW_LABEL_MAX;
    if (overflowed) overflowLines.push(`${head.replace(/[*_`[\]]/g, '\\$&')}: ${tag}`);
    return [{ text: overflowed ? head : full, callback_data: `srf_sh:${design}|${s.shade}|${s.availPkgs}` }];
  });
  // Bulk shortcut: take every shade of this design at its full remaining
  // quantity in one tap (cart-adjusted), instead of picking shade-by-shade.
  const totalBales = shades.reduce((sum, s) => sum + (s.availPkgs > 0 ? s.availPkgs : 0), 0);
  if (totalBales > 0) {
    const qtyLabel = useThans
      ? unitDisplayService.formatHoldingPair(shades.flatMap((s) => (s.availPkgs > 0 ? (s.availRows || []) : [])), null, roster)
      : `${totalBales} ${totalBales === 1 ? unit.singular : unit.plural}`;
    rows.push([{
      text: `✅ Take ALL ${shades.length} shades (${qtyLabel})`,
      callback_data: `srf_all:${design}`,
    }]);
  }
  const navRow = [{ text: '⬅️ Back to designs', callback_data: 'srf_back:design' }];
  // SRF-ADD — Add More lands here now, so with items in the cart the cart
  // is one tap away too (srf_back:cart clears this combo first).
  if (cart.length) navRow.push({ text: '🛒 Back to cart', callback_data: 'srf_back:cart' });
  rows.push(navRow);

  // TV-4/TV-5 — a fully-sold design (no remaining shades) renders as an
  // info screen on every warehouse: shade buttons show "(0B=0t / NB=Mt)"
  // (than-visible) or "(0B / NB)" (bales-only) and the header says so.
  const soldOutDesign = !shades.length;
  const soldOutNote = soldOutDesign ? '\n\n_Sold out — nothing available to add._' : '';
  // TV-4b/TV-5 — pairs evicted from overlong buttons, one body line per
  // shade (body text wraps, never truncates), on every warehouse.
  const overflowNote = overflowLines.length ? `\n${overflowLines.join('\n')}` : '';

  // ── Path A: catalog photo exists → send a single photo+caption+buttons
  // message so the shade buttons sit directly under the image with no
  // separator text in between. We track its message_id on the session
  // (previewMessageId) so the next step can delete it cleanly. flowMessageId
  // is nulled because Telegram doesn't allow editMessageText on photo
  // messages — the next text-only step (quantity) will land as a fresh send
  // and re-anchor flowMessageId itself.
  // CART-PEEK — one caption for both photo renders (morph-back and fresh
  // combo). The basket sits before the TV-4b overflow lines, which belong
  // beside the buttons they describe, and is sized to the room the caption
  // has left under Telegram's 1,024.
  const shadeHead = `📷 *${design}* — *${warehouse}*`;
  const shadeCaption = `${shadeHead}${cartPeek(session, {
    budget: TELEGRAM_CAPTION_MAX - (shadeHead + soldOutNote + overflowNote).length,
  })}${soldOutNote}${overflowNote}`;
  let comboSent = null;
  if (asset && session) {
    try {
      // CAT-P1 — a design whose shade card runs to more than one page sends
      // the pages as ONE album, then the picker beneath it: Telegram albums
      // cannot carry an inline keyboard, so the buttons need their own
      // message. A single-page design keeps the tighter photo+buttons combo.
      const pages = await designAssetsService.getPhotosForSend(design);
      if (pages.length > 1) {
        // SHP-1 — a shade photo combo may still be on screen (Back from the
        // quantity step); an album cannot morph, so clear before re-sending.
        await clearDesignPreview(bot, chatId, userId);
        const albumIds = await designAssetsService.sendDesignAlbum({
          bot, chatId, photos: pages,
          caption: `📷 *${design}* — *${warehouse}* · ${pages.length} pages`,
        });
        if (albumIds.length) {
          // The janitor sweeps _auxMsgIds when the flow goes stale, so the
          // album is cleaned up with the rest of the screen, not left behind.
          session._auxMsgIds = [...(session._auxMsgIds || []), ...albumIds];
          const picker = await bot.sendMessage(chatId,
            `📦 *${design}* in *${warehouse}*${cartPeek(session)}${soldOutDesign ? soldOutNote : '\n\nSelect shade:'}${overflowNote}`, {
              parse_mode: 'Markdown',
              reply_markup: { inline_keyboard: rows },
            });
          if (picker && picker.message_id) {
            session.previewMessageId = picker.message_id;
            session.previewIsPhoto = false;
            session.flowMessageId = null;
            sessionStore.set(userId, session);
          }
          return;
        }
        // Album failed to send → fall through to the single-photo combo.
      }
      const photoAsset = pages.length ? pages[0] : await designAssetsService.getPhotoForSend(design);
      if (photoAsset && photoAsset.photo) {
        // SHP-1 — Back from a morphed shade photo: the SAME message becomes
        // the swatch page + shade chips again. Falls back to a fresh combo
        // when the page photo is not yet a file_id (first send from Drive).
        if (keepForMorph && session.previewMessageId && session.previewIsPhoto) {
          const back = await require('../services/shadePhotoPresenter').morphToPage(bot, chatId, session.previewMessageId, {
            photo: photoAsset.photo,
            caption: shadeCaption,
            rows,
          });
          if (back) {
            if (session.flowMessageId) await bot.deleteMessage(chatId, session.flowMessageId).catch(() => {});
            session.flowMessageId = null;
            sessionStore.set(userId, session);
            return;
          }
          await clearDesignPreview(bot, chatId, userId);
        }
        comboSent = await bot.sendPhoto(chatId, photoAsset.photo, {
          caption: shadeCaption,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: rows },
        });
        // Cache the Telegram file_id (best effort) so subsequent sends
        // for this design hit the fast path immediately.
        if (photoAsset.photoSource !== 'telegram_file_id' && comboSent && comboSent.photo && comboSent.photo.length) {
          const fid = comboSent.photo[comboSent.photo.length - 1].file_id;
          designAssetsService.cacheTelegramFileId(photoAsset.rowIndex, fid).catch(() => {});
        }
      }
    } catch (e) {
      logger.warn(`showShadesForDesign(${design}): photo+combo send failed, falling back to text picker — ${e.message}`);
      comboSent = null;
    }
  }

  if (comboSent && comboSent.message_id) {
    session.previewMessageId = comboSent.message_id;
    session.previewIsPhoto = true; // SHP-1 — morphable on the shade tap
    session.flowMessageId = null;
    sessionStore.set(userId, session);
    return;
  }

  // SHP-1 — a kept combo that Path A could not morph must not linger above
  // the text picker.
  if (keepForMorph) await clearDesignPreview(bot, chatId, userId);

  // ── Path B: no catalog photo (or send failed) → text-only shade picker
  // edited in place, exactly as before (TV-4: sold-out designs swap the
  // "Select shade:" prompt for the sold-out note — the buttons are info).
  const bodyText = soldOutDesign
    ? `📦 *${design}* in *${warehouse}*${cartPeek(session)}${soldOutNote}\n_(remaining / opening)_${overflowNote}`
    : `📦 *${design}* in *${warehouse}*${cartPeek(session)}\n\nSelect shade:${overflowNote}`;
  await editOrSendAnchored(bot, chatId, userId, bodyText, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

async function showQuantityPicker(bot, chatId, userId, design, shade, warehouse, availPkgs, labelsOverride, opts = {}) {
  const labels = labelsOverride || await productTypesRepo.getLabels('fabric');
  // UX-2 (item 5) — the count prints in rule-6c grammar ("4B"); the
  // question names the unit in the plural whatever the count.
  const askPlural = productTypesRepo.pluralize(labels.container_label, 2).toLowerCase();
  const session = sessionStore.get(userId);
  // Look the name up by shade key on the active session — set when the
  // user tapped the shade combo (or when single-shade auto-pick fired
  // in showShadesForDesign). If the design has no catalog asset, this
  // is empty and the header degrades to plain "Shade: 3".
  const shadeRef = formatShadeRef(shade, session && session.currentShadeName);

  // TV-4 — a fully-sold shade tapped from the info list (than-visible
  // warehouses) has nothing addable: show a note + back instead of qty
  // chips. Also blocks the Custom Quantity dead-end at 0 available, so a
  // 0-available selection can never produce an addable cart line.
  // SHP-1 — the knob is real: off = every path below is the pre-SHP-1 one
  // (no morph, no shade photo, no 🔍 chip; the combo is dropped at the tap).
  const shadePresenter = require('../services/shadePhotoPresenter');
  const shpOn = await shadePresenter.isEnabled();
  if (!(Number(availPkgs) > 0)) {
    const backBtn = (session && session.singleShadeDesign)
      ? { text: '⬅️ Back to designs', callback_data: 'srf_back:design' }
      : { text: '⬅️ Back to shades', callback_data: 'srf_back:shade' };
    // CART-PEEK — this note MORPHS the same photo whose caption was just
    // carrying the basket; without the peek the basket would vanish.
    const soldText = `🧵 *${design}* · *${shadeRef}*\n🏭 ${warehouse} · Sold out${cartPeek(session)}\n\n_Nothing available to add._`;
    // SHP-1 — a sold-out info tap morphs the combo's caption in place, so
    // the combo's live chips and a 'Sold out' card never stack up.
    if (shpOn && session && session.previewMessageId && session.previewIsPhoto) {
      const ok = await shadePresenter.morphToShade(bot, chatId, session.previewMessageId, {
        design, shadeNo: shade, arrivalBatch: session.arrivalBatch, caption: soldText, rows: [[backBtn]], fullQualityRow: null,
      });
      if (ok) {
        if (session.flowMessageId) await bot.deleteMessage(chatId, session.flowMessageId).catch(() => {});
        session.flowMessageId = null;
        sessionStore.set(userId, session);
        return;
      }
    }
    if (session) await clearDesignPreview(bot, chatId, userId);
    await editOrSendAnchored(bot, chatId, userId, soldText, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[backBtn]] },
    });
    return;
  }

  const quickNums = [];
  for (let n = 1; n <= Math.min(availPkgs, 10); n++) quickNums.push(n);
  if (availPkgs > 10 && !quickNums.includes(availPkgs)) quickNums.push(availPkgs);

  const rows = [];
  for (let i = 0; i < quickNums.length; i += 5) {
    const row = [];
    for (let j = i; j < Math.min(i + 5, quickNums.length); j++) {
      const n = quickNums[j];
      const label = n === availPkgs ? `All (${n})` : String(n);
      row.push({ text: label, callback_data: `srf_qty:${n}` });
    }
    rows.push(row);
  }
  rows.push([{ text: '✏️ Custom Quantity', callback_data: 'srf_qty:__custom__' }]);
  // Single-shade designs have no shade-selection step, so "Back to shades"
  // would just loop straight back to this same quantity page. Send them to
  // the design picker instead. Multi-shade designs keep "Back to shades".
  const singleShade = !!(session && session.singleShadeDesign);
  rows.push([singleShade
    ? { text: '⬅️ Back to designs', callback_data: 'srf_back:design' }
    : { text: '⬅️ Back to shades', callback_data: 'srf_back:shade' }]);

  // CART-PEEK — the basket sits between the availability line and the
  // question, so the question stays nearest the chips.
  const qtyHead = `🧵 *${design}* · *${shadeRef}*\n🏭 ${warehouse} · ${unitDisplayService.formatCounts({ bales: availPkgs })} available`;
  const qtyAsk = `\n\nHow many ${askPlural}?`;
  const caption = `${qtyHead}${cartPeek(session, { budget: TELEGRAM_CAPTION_MAX - (qtyHead + qtyAsk).length })}${qtyAsk}`;

  // SHP-1 (owner, 02-Sep-2026) — the shade's own GARMENT photo
  // (specs/SHP-1_SHADE_PHOTOS.md). Resolved once; a 🔍 Full-quality chip
  // joins the card whenever a photo exists (Telegram recompresses photos,
  // never documents).
  const shadeAsset = shpOn ? await shadePresenter.resolveShadePhoto(design, shade, session && session.arrivalBatch) : null;
  const fullQualityRow = shadeAsset ? [shadePresenter.fullQualityButton('srf_shpfull')] : null;
  const qRows = shadePresenter.withRowBeforeLast(rows, fullQualityRow);

  // Multi-shade: the shade tap MORPHS the photo combo in place — the swatch
  // page becomes this shade's garment photo, the caption becomes the
  // quantity question, the chips become quantities. One message, no
  // scrolling. With no shade photo the picture stays and only the words
  // change — still one message, still better than the old second card.
  if (shpOn && !singleShade && session && session.previewMessageId && session.previewIsPhoto) {
    const morphed = await shadePresenter.morphToShade(bot, chatId, session.previewMessageId, {
      design, shadeNo: shade, arrivalBatch: session.arrivalBatch, caption, rows, fullQualityRow,
    });
    if (morphed) {
      // A text card from an earlier step (a sold-out note, a custom-quantity
      // prompt) must not linger under the morphed photo.
      if (session.flowMessageId) await bot.deleteMessage(chatId, session.flowMessageId).catch(() => {});
      session.flowMessageId = null;
      sessionStore.set(userId, session);
      return;
    }
  }
  if (!singleShade && session) {
    // No morphable combo (album picker, text picker, or the edit failed):
    // drop what is on screen — the pre-SHP-1 behaviour — and, when a shade
    // photo exists, show it as a fresh photo+buttons combo.
    await clearDesignPreview(bot, chatId, userId);
    if (shadeAsset && shadeAsset.photo) {
      try {
        const sent = await bot.sendPhoto(chatId, shadeAsset.photo, {
          caption, parse_mode: 'Markdown', reply_markup: { inline_keyboard: qRows },
        });
        if (shadeAsset.photoSource !== 'telegram_file_id' && sent && sent.photo && sent.photo.length) {
          require('../services/designShadeAssetsService')
            .cachePhotoFileId(shadeAsset.row.rowIndex, sent.photo[sent.photo.length - 1].file_id).catch(() => {});
        }
        if (sent && sent.message_id) {
          session.previewMessageId = sent.message_id;
          session.previewIsPhoto = true;
          session.flowMessageId = null;
          sessionStore.set(userId, session);
          return;
        }
      } catch (e) {
        logger.warn(`showQuantityPicker(${design}): shade photo combo failed, text fallback — ${e.message}`);
      }
    }
  }

  // SINGLE-SHADE PHOTO PARITY: multi-shade designs show the catalog photo on
  // the shade picker (Path A in showShadesForDesign), but single-shade designs
  // skip that step and land straight here — leaving them photo-less. For a
  // single-shade design, render the quantity step as a photo+buttons combo so
  // it gets the same visual. Falls back to the text picker when there's no
  // catalog asset or the send fails.
  if (singleShade && session) {
    try {
      // CAT-P1 — same album rule as the shade picker: 2+ pages go up as one
      // album with the quantity buttons on the message beneath.
      const pages = await designAssetsService.getPhotosForSend(design);
      if (pages.length > 1) {
        await clearDesignPreview(bot, chatId, userId);
        const albumIds = await designAssetsService.sendDesignAlbum({
          bot, chatId, photos: pages, caption: `📷 *${design}* · ${pages.length} pages`,
        });
        if (albumIds.length) {
          session._auxMsgIds = [...(session._auxMsgIds || []), ...albumIds];
          const picker = await bot.sendMessage(chatId, caption, {
            parse_mode: 'Markdown', reply_markup: { inline_keyboard: qRows },
          });
          if (picker && picker.message_id) {
            session.previewMessageId = picker.message_id;
            session.previewIsPhoto = false;
            session.flowMessageId = null;
            sessionStore.set(userId, session);
            return;
          }
        }
      }
      const photoAsset = pages.length ? pages[0] : await designAssetsService.getPhotoForSend(design);
      // SHP-1 — the single shade's own garment photo wins over the page.
      const pick = (shadeAsset && shadeAsset.photo)
        ? { photo: shadeAsset.photo, isShade: true }
        : ((photoAsset && photoAsset.photo) ? { photo: photoAsset.photo, isShade: false } : null);
      if (pick) {
        await clearDesignPreview(bot, chatId, userId);
        const sent = await bot.sendPhoto(chatId, pick.photo, {
          caption,
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: qRows },
        });
        if (sent && sent.photo && sent.photo.length) {
          const fid = sent.photo[sent.photo.length - 1].file_id;
          if (pick.isShade && shadeAsset.photoSource !== 'telegram_file_id') {
            require('../services/designShadeAssetsService').cachePhotoFileId(shadeAsset.row.rowIndex, fid).catch(() => {});
          } else if (!pick.isShade && photoAsset.photoSource !== 'telegram_file_id') {
            designAssetsService.cacheTelegramFileId(photoAsset.rowIndex, fid).catch(() => {});
          }
        }
        if (sent && sent.message_id) {
          session.previewMessageId = sent.message_id;
          session.previewIsPhoto = true;
          session.flowMessageId = null;
          sessionStore.set(userId, session);
          return;
        }
      }
    } catch (e) {
      logger.warn(`showQuantityPicker(${design}): photo combo failed, text fallback — ${e.message}`);
    }
  }

  await editOrSendAnchored(bot, chatId, userId, caption, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
}

function addToCart(session, design, shade, quantity) {
  if (!session.cart) session.cart = [];
  // SRF-ADD — the design "Add More" returns to (see addMoreDesign). Set
  // here so every add path (quantity chip, typed quantity, Take ALL)
  // agrees; cleared by "Back to designs".
  session.lastAddedDesign = design;
  // Capture the shade name (from session.currentShadeName, set when the
  // shade was picked) on every cart line. This is what lets cart text,
  // confirmation summaries, and admin notifications all show the shade
  // color even though the photo bubble is no longer in the chat.
  const shadeName = (session.currentShadeName || '').trim();
  const existing = session.cart.find((c) => c.design === design && c.shade === shade);
  if (existing) {
    existing.quantity += quantity;
    if (!existing.shadeName && shadeName) existing.shadeName = shadeName;
  } else {
    session.cart.push({ design, shade, shadeName, quantity });
  }
}

/**
 * UX-2 — supply-cart lines in the shape utils/cartFormat draws (icon,
 * design, category name, shade ref, quantity). Every supply card builds
 * its block from this one map so the six cards can never drift.
 * @param {Array<object>} cart supply_req_flow session cart
 * @returns {Array<object>}
 */
function supplyCartRows(cart) {
  return (cart || []).map((c) => {
    const m = getMaterialInfo(c.design);
    return { icon: m.icon, design: c.design, name: m.name, shadeRef: formatShadeRef(c.shade, c.shadeName), quantity: c.quantity };
  });
}

/**
 * CART-PEEK (owner, 16-Sep-2026) — the basket as a block under a picker
 * card, or '' when the cart is empty. Every picker (design list, shade
 * picker, quantity card, typed prompt) appends this so the person picking
 * the NEXT line can see the ones already picked. Leading blank line
 * included so callers splice it into a caption without spacing logic.
 *
 * `markdown` (default true): design codes and shade names come from the
 * catalogue and the sheet; one stray `_` in a shade name would 400 a
 * Markdown caption and take the whole picker with it (TRM-1 class), so the
 * peek escapes them exactly as the overflow lines beside it do. The typed
 * Custom Quantity prompt is plain text and passes false.
 *
 * `budget`: the characters this block may occupy. Photo captions are capped
 * at 1,024 by Telegram and the shade picker's caption already carries
 * overflow lines, so the two photo call sites pass the ROOM LEFT rather
 * than a fixed number. Past the budget the lines go and the tally stays;
 * past even that, nothing — a caption that cannot send is worse than a
 * caption without the basket.
 *
 * @param {object|null} session supply_req_flow session
 * @param {{markdown?: boolean, budget?: number}} [opts]
 * @returns {string}
 */
function cartPeek(session, opts = {}) {
  const cart = (session && session.cart) || [];
  if (!cart.length) return '';
  const rows = opts.markdown !== false ? supplyCartRowsMd(cart) : supplyCartRows(cart);
  const budget = Number.isFinite(Number(opts.budget)) ? Number(opts.budget) : CART_PEEK_MAX_CHARS;
  const full = `\n\n${cartFormat.formatCartPeek(rows)}`;
  if (full.length <= budget) return full;
  const tallyOnly = `\n\n🛒 In cart · ${cartFormat.formatCartTally(rows)} — full list in the cart`;
  return tallyOnly.length <= budget ? tallyOnly : '';
}
const CART_PEEK_MAX_CHARS = 420;
const TELEGRAM_CAPTION_MAX = 1024;

/**
 * CART-PEEK b — the same rows, Markdown-safe. Design codes and shade names
 * come from the catalogue and the sheet; every requester-side cart render
 * (peek, cart card, confirmation, receipt) is a legacy-Markdown send, and
 * one `_` in a shade name 400s the whole message. Escapes `* _ \` [` —
 * NOT `]`: legacy Markdown has no `\]` escape and renders that backslash.
 * The approval card builds its own plain-text rows and is untouched.
 */
function supplyCartRowsMd(cart) {
  const esc = (v) => String(v).replace(/[*_`[]/g, '\\$&');
  return supplyCartRows(cart).map((r) => ({ ...r, design: esc(r.design), shadeRef: esc(r.shadeRef) }));
}

async function buildCartText(session) {
  const cart = session.cart || [];
  if (!cart.length) return '🛒 Cart is empty.';
  // UX-2 — the shared cart block (utils/cartFormat): design header, shade
  // bullets in rule-6c counts, one Σ tally; no category on the requester's
  // own card (owner, 11-Sep-2026).
  const block = cartFormat.formatCart(supplyCartRowsMd(cart), { showCategory: false });
  return `🛒 *Supply Cart* · 🏭 ${session.warehouse}\n\n${block}`;
}

/**
 * Minimalist cart view for the Transfer handoff: design shown once as a
 * header, shades folded into bullet lines, total in the header. Distinct from
 * buildCartText (the supply-checkout view) so the supply flow is untouched.
 * @param {object} session supply_req_flow session with a `cart`
 * @returns {Promise<string>} Markdown text
 */
async function buildTransferCartText(session) {
  const cart = session.cart || [];
  if (!cart.length) return '🚚 Transfer cart is empty.';
  // TRF-26 — in complete bales + loose thans when the transfer reads the cart that way.
  const asTransfer = await require('../flows/transferFlow').cartTransferText(session.warehouse, cart, session.arrivalBatch);
  if (asTransfer) return asTransfer;
  const labels = await productTypesRepo.getLabels(session.productType || 'fabric');
  const total = cart.reduce((s, c) => s + c.quantity, 0);
  const balesPlural = productTypesRepo.pluralize(labels.container_label, total).toLowerCase();
  const byDesign = new Map();
  for (const c of cart) {
    if (!byDesign.has(c.design)) byDesign.set(c.design, []);
    byDesign.get(c.design).push(c);
  }
  const blocks = [];
  for (const [design, items] of byDesign) {
    const m = getMaterialInfo(design);
    const head = `${m.icon} *${design}* ${m.name}`.trimEnd();
    const bullets = items.map((c) => ` • ${formatShadeRef(c.shade, c.shadeName)} ×${c.quantity}`);
    blocks.push([head, ...bullets].join('\n'));
  }
  return `🚚 *Transfer Cart* · 🏭 ${session.warehouse} · ${total} ${balesPlural}\n\n${blocks.join('\n\n')}`;
}

/**
 * SRF-ADD (owner, 11-Sep-2026) — which design "➕ Add More" should re-open.
 *
 * The owner's case: after adding 202/201 shade 3, Add More jumped to the
 * design LIST, so the next shade of the same design was a hunt through
 * fifteen buttons. Now Add More lands on that design's shade picker (which
 * already offers "Back to designs"), but only while the design still has
 * TWO or more shades in stock net of the cart: one remaining shade would
 * auto-skip to its quantity card (showShadesForDesign's single-shade
 * branch) and read as a loop, and a design with nothing left has no picker
 * to show — both keep the design list. Returns the design, or null.
 * @param {object} session supply_req_flow session
 * @returns {Promise<string|null>}
 */
async function addMoreDesign(session) {
  const design = session && session.lastAddedDesign;
  if (!design) return null;
  const avail = await getAdjustedAvailability(session.warehouse, session.cart || [], session.arrivalBatch, session.category);
  const left = avail.filter((a) => a.design === design && a.availPkgs > 0);
  return left.length >= 2 ? design : null;
}

async function showCartSummary(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'supply_req_flow') return;
  session.step = 'cart';
  sessionStore.set(userId, session);

  const text = await buildCartText(session);
  const rows = [
    [{ text: '➕ Add More', callback_data: 'srf_cart:add' }, { text: '🗑️ Remove', callback_data: 'srf_cart:remove' }],
    [{ text: '➡️ Checkout', callback_data: 'srf_cart:proceed' }, { text: '❌ Cancel', callback_data: 'srf_cart:cancel' }],
  ];
  // Admin-only handoff into the TRF-2 transfer wizard (prefilled from cart).
  if (auth.isAdmin(String(userId))) {
    // TRF-26 — the button says what the transfer would carry (`as 4B + 19t`) when that is not the cart's own count.
    const asTransfer = await require('../flows/transferFlow').cartTransferButton(session.warehouse, session.cart, session.arrivalBatch);
    rows.splice(1, 0, [{ text: asTransfer || '🚚 Transfer', callback_data: 'srf_cart:transfer' }]);
  }
  await editOrSendAnchored(bot, chatId, userId, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function getTopBuyersForDesigns(designs) {
  const allInv = await inventoryRepository.getAll();
  const designSet = new Set(designs.map((d) => String(d).toUpperCase()));
  const sold = allInv.filter((r) => r.status === 'sold' && r.soldTo && designSet.has(String(r.design).toUpperCase()));
  const buyerMap = new Map();
  for (const r of sold) {
    const name = r.soldTo;
    if (!buyerMap.has(name)) buyerMap.set(name, 0);
    buyerMap.set(name, buyerMap.get(name) + (r.yards * r.pricePerYard));
  }
  return [...buyerMap.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

async function showSupplyCustomerPicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const cart = (session && session.cart) || [];
  const cartDesigns = [...new Set(cart.map((c) => c.design))];

  // CUS-3 — only the customers of THIS store (column N), buyers first, the
  // never-bought last as 🆕; 🌐 All customers behind See More is the door out.
  const customerScope = require('../services/customerScope');
  const store = (session && session.warehouse) || '';
  const scoped = customerScope.forStore(await customersRepo.getAll(), store);
  const activeNames = new Set(scoped.all.map((c) => c.name));

  const topBuyers = await getTopBuyersForDesigns(cartDesigns);
  const suggested = topBuyers.filter((n) => activeNames.has(n)).slice(0, 6);
  const suggestedSet = new Set(suggested);
  const storeNote = store ? ` · 🏭 ${String(store).replace(/[*_`[\]]/g, '\\$&')}` : '';

  const rows = [];
  const pair = (list, icon) => {
    for (let i = 0; i < list.length; i += 2) {
      const row = [{ text: customerScope.chipLabel(list[i], icon), callback_data: `srf_cu:${list[i].name}` }];
      if (list[i + 1]) row.push({ text: customerScope.chipLabel(list[i + 1], icon), callback_data: `srf_cu:${list[i + 1].name}` });
      rows.push(row);
    }
  };
  if (suggested.length) {
    const designLabel = cartDesigns.length <= 3 ? cartDesigns.join(', ') : `${cartDesigns.length} designs`;
    const headerText = `👤 Select customer${storeNote}\n\n⭐ *Top buyers of ${designLabel}:*`;
    for (let i = 0; i < suggested.length; i += 2) {
      const row = [{ text: `⭐ ${suggested[i]}`, callback_data: `srf_cu:${suggested[i]}` }];
      if (suggested[i + 1]) row.push({ text: `⭐ ${suggested[i + 1]}`, callback_data: `srf_cu:${suggested[i + 1]}` });
      rows.push(row);
    }
    const remaining = scoped.all.filter((c) => !suggestedSet.has(c.name));
    if (remaining.length) {
      rows.push([{ text: '📋 See More Customers', callback_data: 'srf_cu:__more__' }]);
    }
    rows.push([{ text: '➕ Add New Customer', callback_data: 'srf_cu:__new__' }]);
    rows.push([{ text: '⬅️ Back to cart', callback_data: 'srf_back:cart' }]);
    await editOrSendAnchored(bot, chatId, userId, headerText, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  } else {
    pair(scoped.buyers, '👤');
    pair(scoped.fresh, '👤');
    if (store) rows.push([{ text: '🌐 All customers', callback_data: 'srf_cu:__all__' }]);
    rows.push([{ text: '➕ Add New Customer', callback_data: 'srf_cu:__new__' }]);
    rows.push([{ text: '⬅️ Back to cart', callback_data: 'srf_back:cart' }]);
    await editOrSendAnchored(bot, chatId, userId, `👤 Select customer${storeNote}`, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  }
}

async function showSupplySalespersonPicker(bot, chatId, userId, showAll = false) {
  // SRF-SP (owner, 11-Sep-2026) — one chip set: 🙋 Me first when the
  // submitter may sell (admin or Sales), 👤 Customer direct second, then
  // the Sales list without the submitter. Built by salespersonChips so the
  // new-customer continuation in approvalEvents shows the identical card;
  // Customer direct is always offered, so the old "no salespersons" dead
  // end no longer exists.
  const salespersonChips = require('../services/salespersonChips');
  const allUsers = await usersRepository.getAll();
  const rows = salespersonChips.buildSalespersonRows({
    submitterId: userId, users: allUsers, adminIds: config.access.adminIds || [], showAll, callbackPrefix: 'srf_sp:',
  });
  rows.push([{ text: '⬅️ Back to customer', callback_data: 'srf_back:customer' }]);
  await editOrSendAnchored(bot, chatId, userId, salespersonChips.HEADER, {
    reply_markup: { inline_keyboard: rows },
  });
}

/**
 * SRF-6 — "🚚 Who will supply it?" The chips are the dispatch staff attached
 * to the store (one rule with the admin picker: supplyAssign.eligibleFor);
 * 📋 See all widens to every dispatch person; `🛂 Let admin choose` appears
 * ONLY when nobody qualifies (R1). The choice rides the request row as
 * `requestedAssignee` and is shown to admins alone.
 */
async function showSupplySupplierPicker(bot, chatId, userId, showAll = false) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'supply_req_flow') return;
  const supplyAssign = require('../services/supplyAssign');
  const users = await usersRepository.getAll();
  const staff = supplyAssign.dispatchStaff(users);
  const list = showAll ? staff : supplyAssign.eligibleFor(users, session.warehouse);
  const store = String(session.warehouse || '').replace(/[*_`[\]]/g, '\\$&');
  let text = `🚚 *Who will supply it?* · 🏭 ${store}\nPick the person who will prepare and hand over the goods.`;
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    const row = [{ text: supplyAssign.chipLabel(list[i]), callback_data: `srf_su:${list[i].user_id}` }];
    if (list[i + 1]) row.push({ text: supplyAssign.chipLabel(list[i + 1]), callback_data: `srf_su:${list[i + 1].user_id}` });
    rows.push(row);
  }
  if (!showAll && staff.length > list.length) rows.push([{ text: `📋 See all (${staff.length})`, callback_data: 'srf_su:__more__' }]);
  if (!list.length) {
    text += showAll
      ? '\n\n_No dispatch person is on the Users sheet — an admin will choose._'
      : `\n\n_No dispatch person is attached to ${store} — an admin will choose._`;
    rows.push([{ text: '🛂 Let admin choose', callback_data: 'srf_su:__admin__' }]);
  }
  rows.push([{ text: '⬅️ Back to salesperson', callback_data: 'srf_back:salesperson' }]);
  await editOrSendAnchored(bot, chatId, userId, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}
async function showSupplyPaymentPicker(bot, chatId, userId) {
  const options = await salesFlow.getPaymentOptions();
  // SRF-PAY (owner, 11-Sep-2026) — the chip LABEL reads the concept
  // ("⏳ Not yet paid (credit)"); the callback carries and the session stores
  // the VALUE ('Not yet paid'), the same word the approval wizard uses.
  // Banks come from Settings BANK_LIST.
  const label = (o) => {
    if (o === 'Cash') return '💵 Cash';
    if (o === 'Not yet paid') return '⏳ Not yet paid (credit)';
    return `🏦 ${o}`;
  };
  const rows = [];
  for (let i = 0; i < options.length; i += 3) {
    const row = [];
    for (let j = i; j < Math.min(i + 3, options.length); j++) {
      row.push({ text: label(options[j]), callback_data: `srf_pm:${options[j]}` });
    }
    rows.push(row);
  }
  rows.push([{ text: '⬅️ Back to supplier', callback_data: 'srf_back:supplier' }]);
  await editOrSendAnchored(bot, chatId, userId, '💳 Select payment mode:', { reply_markup: { inline_keyboard: rows } });
}

async function showSupplyDatePicker(bot, chatId, userId) {
  // TIME-1 — chip labels AND the stored supply date come from the Lagos day.
  const today = todayInLagos();
  const tomorrow = lagosDayPlus(1);
  const nextMon = nextWeekday(1);
  const nextFri = nextWeekday(5);
  const rows = [
    [{ text: `📅 Today (${fmtDate(today)})`, callback_data: `srf_dtpick:${today}` }],
    [{ text: `📅 Tomorrow (${fmtDate(tomorrow)})`, callback_data: `srf_dtpick:${tomorrow}` }],
    [
      { text: `Mon (${fmtDate(nextMon)})`, callback_data: `srf_dtpick:${nextMon}` },
      { text: `Fri (${fmtDate(nextFri)})`, callback_data: `srf_dtpick:${nextFri}` },
    ],
    [{ text: '🗓️ Pick from calendar', callback_data: 'srf_dtcal:0' }],
    [{ text: '⬅️ Back to payment', callback_data: 'srf_back:payment' }],
  ];
  return editOrSendAnchored(bot, chatId, userId, '📅 Select supply date:', { reply_markup: { inline_keyboard: rows } });
}

async function showSupplyConfirmation(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'supply_req_flow') return;

  // UX-2 (item 3) — label-less, the same shape as the submitted receipt:
  // header · cart block · the four facts · one-line ask.
  const block = cartFormat.formatCart(supplyCartRowsMd(session.cart), { showCategory: false });
  let text = `📦 *Supply request* · 🏭 ${session.warehouse}\n\n${block}\n`;
  text += `👤 ${session.customer}\n`;
  text += `🧑 ${session.salesperson}\n`;
  text += `🚚 ${session.supplier ? session.supplier.name : 'Admin to choose'}\n`;
  text += `💳 ${session.paymentMode}\n`;
  text += `📅 ${fmtDate(session.supplyDate)}\n\n`;
  text += `📎 Receipt photo or PDF, or Skip.`;

  session.step = 'document';
  session.awaitingDocument = true;
  sessionStore.set(userId, session);

  await editOrSendAnchored(bot, chatId, userId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [{ text: '⏭️ Skip (No receipt)', callback_data: 'srf_doc:skip' }, { text: '❌ Cancel', callback_data: 'srf_doc:cancel' }],
      [{ text: '⬅️ Back to date', callback_data: 'srf_back:date' }],
    ] },
  });
}

async function finalizeSupplyRequest(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'supply_req_flow') return;

  session.step = 'confirm';
  session.awaitingDocument = false;
  sessionStore.set(userId, session);

  const block = cartFormat.formatCart(supplyCartRowsMd(session.cart), { showCategory: false });
  let text = `✅ *Confirm supply request* · 🏭 ${session.warehouse}\n\n${block}\n`;
  text += `👤 ${session.customer}\n`;
  text += `🧑 ${session.salesperson}\n`;
  text += `🚚 ${session.supplier ? session.supplier.name : 'Admin to choose'}\n`;
  text += `💳 ${session.paymentMode}\n`;
  text += `📅 ${fmtDate(session.supplyDate)}\n`;
  if (session.docFileId) text += `📎 Document attached\n`;
  text += `\nTap Confirm to submit.`;

  await editOrSendAnchored(bot, chatId, userId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [{ text: '✅ Confirm & Submit', callback_data: 'srf_conf:yes' }],
      [{ text: '⬅️ Back', callback_data: 'srf_back:document' }, { text: '❌ Cancel', callback_data: 'srf_conf:cancel' }],
    ] },
  });
}

/* ─── ADMIN CONTROLS ─── */

async function showUserManagement(bot, chatId, viewerId) {
  const users = await usersRepository.getAll();
  const userRoster = require('../services/userRoster');
  let text = '👥 *User Management*\n\n';
  // ADM-1 (owner, 19-Dec-2026) — who may approve is the Railway ADMIN_IDS
  // list: those admins come first, by number and name (in the admin's own
  // private chat only). FIX-USERSMD — a name, department or store that
  // holds a Markdown character no longer makes Telegram refuse the screen.
  text += await userRoster.adminBlock({ bot, chatId, viewerId, users });
  for (const u of users) text += userRoster.userLines(u);
  text += '\nSelect action:';
  await sendLong(bot, chatId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [{ text: '🏢 Assign Department', callback_data: 'adm:assign_dept' }],
      [{ text: '🏭 Assign Warehouses', callback_data: 'adm:assign_wh' }],
      [{ text: '🎚 Change Role', callback_data: 'rol:start' }],
      [{ text: '➕ Add New User', callback_data: 'adm:add_user' }],
    ] },
  });
}

/**
 * Start a sale flow: collect all required fields, then show summary for confirmation.
 */
async function startSaleFlow(bot, chatId, msg, userId, saleType, items, intent) {
  // SELL-T1 (owner 20-Jul): typed bale NUMBERS are welcome — they preload
  // the tappable Sell Bale flow (validated against the sheet, warehouse
  // tap on ambiguity) and the flow's chips handle salesperson and date.
  // Typed names/banks/dates are deliberately ignored — that's where the
  // typo class lived (ST-1 migration, 14-Jul). DSP-1: a typed customer is
  // dropped here too, which is what keeps "Sell Bale 5801 to Adamu" from
  // bypassing the admin's customer assignment at approval.
  const typedPkgs = (saleType === 'sell_package' || saleType === 'sell_batch')
    ? (items || []).map((it) => it.packageNo).filter(Boolean)
    : [];
  if (typedPkgs.length) {
    const sellBaleFlow = require('../flows/sellBaleFlow');
    await sellBaleFlow.startWithBales(bot, chatId, userId, typedPkgs);
    return;
  }
  await bot.sendMessage(chatId,
    '🛒 Sales now run through *💰 Sell Bale* — tap your way through container, bales, salesperson and date. The admin assigns the customer, rate and payment when approving.',
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '💰 Open Sell Bale', callback_data: 'act:sell_bale' }]] } });
  return;
  // Typed path retained below for a fast rollback (delete the redirect
  // block above to restore it).
  // eslint-disable-next-line no-unreachable
  salesFlow.startSession(userId, saleType, items, intent);
  const session = salesFlow.getSession(userId);
  const missing = salesFlow.getMissingFields(session.collected);

  if (!missing.length) {
    session.awaitingDocument = true;
    session.pendingField = null;
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, '📎 Please send the *sales bill photo or PDF* to attach with this sale.', { parse_mode: 'Markdown' });
    return;
  }

  const payOpts = await salesFlow.getPaymentOptions();
  session.pendingField = missing[0];
  sessionStore.set(userId, session);
  await bot.sendMessage(chatId, salesFlow.getNextQuestion(missing[0], payOpts));
}

/**
 * Handle responses during an active sale flow session.
 */
async function handleSaleSession(bot, chatId, msg, userId, text, session) {
  if (text.toLowerCase() === 'cancel') {
    // SJ-4 — sweep the flow's tracked prompts (and any live confirm card)
    // before the session goes; only the cancel notice should remain.
    await disposeAux(bot, chatId, userId);
    if (session.confirmMsgId) {
      try { await bot.deleteMessage(chatId, session.confirmMsgId); } catch (_) { /* already gone */ }
    }
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, 'Sale cancelled.');
    return true;
  }

  if (session.awaitingDocument) {
    const nag = await bot.sendMessage(chatId, '📎 Please send a *photo* or *PDF document* of the sales bill. Type "cancel" to abort.', { parse_mode: 'Markdown' });
    if (nag && nag.message_id) trackAux(userId, nag.message_id); // SJ-4 — swept at submit/cancel
    return true;
  }

  if (!session.pendingField) return false;

  // CUS-1 — the pendingNewCustomer collection (name/phone/address typed
  // mid-sale) is gone: customer entry left the sale pipeline with DSP-1 and
  // creation is single-door now. Stale sessions fall through harmlessly.

  const validation = await salesFlow.validateField(session.pendingField, text);
  if (!validation.valid) {
    await bot.sendMessage(chatId, validation.message);
    return true;
  }

  session.collected[session.pendingField] = validation.value;
  session.pendingField = null;
  const missing = salesFlow.getMissingFields(session.collected);

  if (missing.length) {
    const payOpts = await salesFlow.getPaymentOptions();
    session.pendingField = missing[0];
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, salesFlow.getNextQuestion(missing[0], payOpts));
    return true;
  }

  session.awaitingDocument = true;
  sessionStore.set(userId, session);
  await bot.sendMessage(chatId, '📎 Please send the *sales bill photo or PDF* to attach with this sale.', { parse_mode: 'Markdown' });
  return true;
}

/**
 * Execute a confirmed sale: if admin, execute directly in batch.
 * If employee, create ONE consolidated approval request for the entire sale.
 */
/** SJ-4 — seal the sale confirm card into the terminal receipt (edit in
 *  place; fresh send only when the card is missing or un-editable). */
async function sealSaleCard(bot, chatId, confirmMsgId, text, opts = {}) {
  if (confirmMsgId) {
    try {
      await bot.editMessageText(text, { chat_id: chatId, message_id: confirmMsgId, ...opts });
      return;
    } catch (_) { /* deleted / >48h — fall through to fresh send */ }
  }
  await bot.sendMessage(chatId, text, opts);
}

async function executeSale(bot, chatId, userId) {
  const session = salesFlow.getSession(userId);
  if (!session) return;
  const details = salesFlow.getSaleDetails(session);
  const sDate = details.salesDate || todayInLagos();

  // Date gating (Lagos TZ):
  //   future → block (those belong in Supply Request with scheduling)
  //   past   → force 2-admin approval even for admins, flag as BACKDATED
  //   today  → proceed as normal
  const cmp = compareWithToday(sDate);
  if (cmp > 0) {
    await bot.sendMessage(chatId,
      `⚠️ *Future-dated sales aren't allowed.* The sale date ${fmtDate(sDate)} is ahead of today (${fmtDate(todayInLagos())}).\n\nUse *Supply Request* for scheduled future deliveries.`,
      { parse_mode: 'Markdown' },
    );
    return;
  }
  // SELL-T2 (owner rule 21-Jul): today AND yesterday are normal sales;
  // BEYOND yesterday is backdated (was: any past date, incl. yesterday).
  const daysBack = cmp < 0 ? daysBeforeToday(sDate) : 0;
  const isBackdated = daysBack >= 2;

  // Fix C — Validate cart at submit-time. Reject if ANY item can't be
  // resolved or has no available thans, so phantoms never enter the queue.
  const cartIssues = [];
  for (const item of session.items) {
    // TRF-INT4 — validate against the item's own warehouse.
    const info = await inventoryService.getPackageSummary(item.packageNo, { warehouse: item.warehouse });
    if (!info) {
      cartIssues.push(`• Bale ${item.packageNo}: not found in inventory`);
      continue;
    }
    if (item.type === 'package') {
      if (!info.availableThans || info.availableThans < 1) {
        cartIssues.push(`• Bale ${item.packageNo}: already sold / no available thans`);
      }
    } else if (item.type === 'than') {
      const t = info.thans?.find((th) => th.thanNo === item.thanNo);
      if (!t) {
        cartIssues.push(`• Bale ${item.packageNo} Than ${item.thanNo}: than not found`);
      } else if (String(t.status || '').toLowerCase() !== 'available') {
        cartIssues.push(`• Bale ${item.packageNo} Than ${item.thanNo}: not available (${t.status || 'unknown'})`);
      }
    } else {
      cartIssues.push(`• Bale ${item.packageNo}: unknown item type "${item.type}"`);
    }
  }
  if (cartIssues.length) {
    await bot.sendMessage(chatId,
      `⚠️ *Cart has ${cartIssues.length} stale/invalid item${cartIssues.length > 1 ? 's' : ''}.* Submission blocked.\n\n${cartIssues.join('\n')}\n\nPlease remove these items and re-submit, or restart the sale.`,
      { parse_mode: 'Markdown' },
    );
    return;
  }

  const risk = await riskEvaluate.evaluate({ action: 'sell_batch', userId });
  // STK-E1 — every sale QUEUES, always. The admin-direct execute branch that
  // used to sit under this block is deleted: unreachable while sell_* is in
  // ALWAYS_APPROVAL_ACTIONS, but it would have become an unapproved sale
  // door the moment that policy drifted (07-Aug audit, latent door #18).
  {
    // Create ONE approval request for the entire sale
    const requestId = genId();
    // DSP-1 — the dispatcher no longer supplies a customer; the admin assigns
    // it at approval, so the card must say that instead of "undefined".
    const collectedCustomer = String(session.collected.customer || '').trim();
    // CARD-4 (owner 23-Aug-2026) — "club together all the paths from the
    // same code in the same layout without any ambiguity."
    //
    // This door used to hand-write its own verbose card ("Bale 1003:
    // 9060-B , 7 thans, 210 yds (Kano office) … Total: 1 Bale (7 thans),
    // 210 yards") while the than sale and the snap sale already rendered
    // CARD-3, so the SAME business event looked different depending on
    // which tile the seller used. The goods are now resolved by the SHARED
    // enrichment and the text comes from the SHARED builder, rendered from
    // the queued actionJSON — so this first card is identical to the one
    // the reminder sweep and the approvals inbox rebuild later.
    const approvalCards = require('../services/approvalCards');
    // CARD-4a — the money snapshot persisted on the queue row is computed
    // from the AUTHORITATIVE warehouse-scoped lookup, exactly as before the
    // card convergence. Card enrichment deliberately declines to describe a
    // printed number that lives under two designs (BUSINESS_RULES §2: never
    // guess) — correct for TEXT, but as the source of totals it stamped
    // 0 yards on the row, which the customer INVOICE is minted from.
    // Presentation converged; the persisted data did not change.
    let totalYards = 0, totalThans = 0;
    // ST-1 Part B — per-design yardage snapshot so the enrichment "Paid in
    // full" chip can compute the sale total at approval time.
    const yardsByDesign = {};
    const renderedPkgs = new Set();
    for (const item of session.items) {
      // TRF-INT4 — resolve against the item's OWN warehouse so a
      // same-numbered bale elsewhere can never misdescribe what will sell.
      const info = await inventoryService.getPackageSummary(item.packageNo, { warehouse: item.warehouse });
      if (!info) continue;                    // unresolved: warned on the card
      if (item.type === 'package') {
        totalThans += info.availableThans;
        totalYards += info.availableYards;
        yardsByDesign[info.design] = (yardsByDesign[info.design] || 0) + info.availableYards;
        renderedPkgs.add(String(item.packageNo));
      } else if (item.type === 'than') {
        const t = info.thans?.find((th) => th.thanNo === item.thanNo);
        totalThans += 1;
        totalYards += t ? t.yards : 0;
        if (t) yardsByDesign[info.design] = (yardsByDesign[info.design] || 0) + t.yards;
        renderedPkgs.add(String(item.packageNo));
      }
    }
    // Distinct printed numbers — the seller's sealed receipt counts BALES,
    // so a five-than sale out of three bales reads "3 Bales", never "5".
    const totalPkgs = renderedPkgs.size;

    const saleDocInfo = session.sale_doc_file_id
      ? { sale_doc_file_id: session.sale_doc_file_id, sale_doc_type: session.sale_doc_type, sale_doc_mime: session.sale_doc_mime }
      : {};
    const backdatedNote = isBackdated ? `Backdated sale (${daysBack} day${daysBack === 1 ? '' : 's'} in past). ` : '';
    const effectiveRiskReason = backdatedNote + (risk.reason || (isBackdated ? 'All backdated sales require admin approval.' : 'All sale operations require admin approval.'));
    // APG-1 — raised through the gate (a double tap is one request).
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, userId,
      actionJSON: { action: 'sale_bundle', items: session.items, customer: session.collected.customer, salesDate: sDate, salesPerson: details.salesPerson, paymentMode: details.paymentMode, backdated: isBackdated, daysBack, totalYards, yardsByDesign, ...saleDocInfo },
      riskReason: effectiveRiskReason, auditMeta: { reason: risk.reason },
    });
    if (!raised.created) return;

    const userLabel = await getRequesterDisplayName(userId, null);
    const isSubmitterAdmin = config.access.adminIds.includes(userId);
    const excludeId = isSubmitterAdmin ? userId : undefined;
    // The card is rendered from the QUEUED row (attachment note and the
    // backdated banner included), never hand-assembled here.
    const detailText = await approvalCards.buildSaleBundleCard({
      action: 'sale_bundle', items: session.items, customer: session.collected.customer,
      salesDate: sDate, salesPerson: details.salesPerson, paymentMode: details.paymentMode,
      backdated: isBackdated, daysBack, totalYards, yardsByDesign, ...saleDocInfo,
    });
    await approvalEvents.notifyAdminsApprovalRequest(bot, requestId, userLabel, detailText, effectiveRiskReason, excludeId);
    if (session.sale_doc_file_id) {
      for (const adminId of config.access.adminIds) {
        if (excludeId && String(adminId) === String(excludeId)) continue;
        try {
          if (session.sale_doc_type === 'document') {
            await bot.sendDocument(adminId, session.sale_doc_file_id, { caption: `📄 Sales bill for request ${requestId}` });
          } else {
            await bot.sendPhoto(adminId, session.sale_doc_file_id, { caption: `📷 Sales bill for request ${requestId}` });
          }
        } catch (e) { logger.error(`Failed to send sale doc to admin ${adminId}`, e.message); }
      }
    }
    const approverLabel = isSubmitterAdmin ? '2nd admin' : 'admin';
    // SJ-4 — sweep bill prompts/nags, then seal the confirm card into the
    // submitted receipt: one message remains (plus the user's own bill).
    // The seal KEEPS the itemized summary the card held — the dispatcher
    // must still see which bales they submitted while approval is pending.
    let sealedText = `⏳ Sale submitted for ${approverLabel} approval. Ref: ${shortRequestRef(requestId)}\n${totalPkgs} Bale${totalPkgs === 1 ? '' : 's'} (${totalThans} thans), ${fmtQty(totalYards)} yards${collectedCustomer ? ` to ${collectedCustomer}` : ' — the admin assigns the customer, rate and payment; you will get the customer name and number back here once approved'}`;
    try {
      sealedText = `${await salesFlow.buildSummary(session)}\n\n${sealedText}`;
    } catch (_) { /* aggregate-only receipt */ }
    await disposeAux(bot, chatId, userId);
    await sealSaleCard(bot, chatId, session.confirmMsgId, sealedText);
    sessionStore.clear(userId);
    return;
  }

}

/** Start the order creation flow — show available designs as inline buttons. */
async function startOrderFlow(bot, chatId, userId) {
  const designs = await inventoryRepository.getDistinctDesigns();
  const designNums = [...new Set(designs.map((d) => d.design.trim()).filter(Boolean))].sort();
  if (!designNums.length) {
    await bot.sendMessage(chatId, 'No designs available in inventory.',
      { reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] } });
    return;
  }
  sessionStore.set(userId, { type: 'order_flow', step: 'design', createdBy: userId });
  const rows = [];
  for (let i = 0; i < designNums.length; i += 3) {
    const row = [];
    for (let j = i; j < i + 3 && j < designNums.length; j++) {
      row.push({ text: designNums[j], callback_data: `od:${designNums[j].slice(0, 50)}` });
    }
    rows.push(row);
  }
  if (rows.length > 30) rows.splice(30);
  rows.push([{ text: '❌ Cancel', callback_data: 'ocanc:1' }]);
  rows.push(menuNav.backToMenuRow());
  await bot.sendMessage(chatId, '📦 *Create Supply Order*\n\nSelect a design:', { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

// ── Flow-module callback routes ──────────────────────────────────────────
// Uniform delegation table for handleCallbackQuery: the first route whose
// prefix matches gets the callback; a truthy return means handled. Thunks
// keep the original lazy-require semantics. Inline/legacy branches (e.g.
// bulkrcv:mode:, pu:, the approval chain) stay in the dispatcher body.
// Register new flows HERE (one line) — see CLAUDE.md "Feature recipe".
const FLOW_CALLBACK_ROUTES = [
  // ST-1 — tappable Sell Bale flow.
  { prefixes: ['sb:'], handle: (bot, cq) => require('../flows/sellBaleFlow').handleCallback(bot, cq) },
  // PTK-1 — Snap Task (photo → task).
  { prefixes: ['ptk:'], handle: (bot, cq) => require('../flows/snapTaskFlow').handleCallback(bot, cq) },
  // SHP-1 — Shade Photos upload door (one garment photo per shade tab).
  { prefixes: ['shp:'], handle: (bot, cq) => require('../flows/shadePhotoFlow').handleCallback(bot, cq) },
  // EDB-1 — the bale card edited in place (dual-admin CRUD on Inventory).
  { prefixes: ['edb:'], handle: (bot, cq) => require('../flows/editBaleFlow').handleCallback(bot, cq) },
  // MYP-1 — linked-person My Products (their taps route via the fence;
  // this line only keeps a stray card in a staff chat from going dead).
  { prefixes: ['myp:'], handle: (bot, cq) => require('../flows/myProductsFlow').handleCallback(bot, cq) },
  // Catalog hub: design assets / browse / search / catalog + CMS flows.
  { prefixes: ['dap:', 'dam:'], handle: (bot, cq) => handleDesignAssetCallback(bot, cq) },
  // PWK-1 — 📷 Photo Work (designs without a photo, assigned and reminded).
  { prefixes: ['pwk:'], handle: (bot, cq) => require('../flows/photoWorkFlow').handleCallback(bot, cq) },
  // DRV-1 — 📥 Photos from Drive.
  { prefixes: ['dpi:'], handle: (bot, cq) => require('../flows/drivePhotosFlow').handleCallback(bot, cq) },
  // TAG-1 — 🏪 Tag a Shop (every button carries its tag; every tap is re-checked).
  { prefixes: ['tgs:'], handle: (bot, cq) => require('../flows/shopTagFlow').handleCallback(bot, cq) },
  // CAT-E1 — 📥 Catalogue Entry.
  { prefixes: ['cen:'], handle: (bot, cq) => require('../flows/catalogueEntryFlow').handleCallback(bot, cq) },
  { prefixes: ['dav:'], handle: (bot, cq) => handleDesignAssetViewCallback(bot, cq) },
  { prefixes: ['dab:', 'das:', 'dat:'], handle: (bot, cq) => handleCatalogBrowseSearchCallback(bot, cq) },
  { prefixes: ['csf:', 'clf:', 'crf:', 'mkr:', 'ctr:'], handle: (bot, cq) => catalogFlows.handleCatalogFlowCallback(bot, cq) },
  { prefixes: ['cms:'], handle: (bot, cq) => catalogFlows.handleCmsCallback(bot, cq) },
  // Hubs + admin lenses.
  { prefixes: ['tsk:'], handle: (bot, cq) => taskFlow.handleCallback(bot, cq) },
  { prefixes: ['nf:'], handle: (bot, cq) => notificationsFlow.handleCallback(bot, cq) },
  { prefixes: ['swv:'], handle: (bot, cq) => salesWorkflowView.handleCallback(bot, cq) },
  // SLG-1 — per-customer Supply Ledger (goods only; admin-gated in-module).
  { prefixes: ['slg:'], handle: (bot, cq) => require('../flows/supplyLedgerFlow').handleCallback(bot, cq) },
  { prefixes: ['pp:'], handle: (bot, cq) => procurementPlanView.handleCallback(bot, cq) },
  // Inbound stock flows.
  { prefixes: ['gr:'], handle: (bot, cq) => goodsReceiptFlow.handleCallback(bot, cq) },
  { prefixes: ['br:'], handle: (bot, cq) => bulkReceiveFlow.handleCallback(bot, cq) },
  { prefixes: ['addstock:'], handle: (bot, cq) => require('../flows/addStockFlow').handleCallback(bot, cq) },
  { prefixes: ['pr:'], handle: (bot, cq) => photoReceiveFlow.handleCallback(bot, cq) },
  // Warehouse / inventory flows.
  { prefixes: ['wh:'], handle: (bot, cq) => warehouseFlow.handleCallback(bot, cq) },
  // WH-R1 — ➖ Remove Warehouse / ↩️ Restore (every tap re-checks ADMIN_IDS and the private chat).
  { prefixes: ['whr:'], handle: (bot, cq) => require('../flows/warehouseRemoveFlow').handleCallback(bot, cq) },
  { prefixes: ['lcost:'], handle: (bot, cq) => require('../flows/landedCostFlow').handleCallback(bot, cq) },
  { prefixes: ['bops:'], handle: (bot, cq) => require('../flows/dailyBranchOpsFlow').handleCallback(bot, cq) },
  { prefixes: ['ofex:'], handle: (bot, cq) => require('../flows/officeExpenseFlow').handleCallback(bot, cq) },
  { prefixes: ['bs:'], handle: (bot, cq) => require('../flows/bundleSaleFlow').handleCallback(bot, cq) },
  { prefixes: ['wai:'], handle: (bot, cq) => require('../flows/warehouseAuditFlow').handleCallback(bot, cq) },
  { prefixes: ['udf:'], handle: (bot, cq) => require('../flows/unitDisplayFlow').handleCallback(bot, cq) },
  { prefixes: ['trf:'], handle: (bot, cq) => require('../flows/transferFlow').handleCallback(bot, cq) },
  { prefixes: ['sbl:'], handle: (bot, cq) => require('../flows/soldBalesFlow').handleCallback(bot, cq) },
  { prefixes: ['sfs:'], handle: (bot, cq) => require('../flows/storeSalesFlow').handleCallback(bot, cq) },
  { prefixes: ['ssa:'], handle: (bot, cq) => require('../flows/salesAccessFlow').handleCallback(bot, cq) },
  { prefixes: ['sdd:'], handle: (bot, cq) => require('../flows/supplyDetailsFlow').handleCallback(bot, cq) },
  { prefixes: ['sdg:'], handle: (bot, cq) => require('../flows/supplyDetailsDesignFlow').handleCallback(bot, cq) },
  { prefixes: ['sds:'], handle: (bot, cq) => require('../flows/stockByShadeFlow').handleCallback(bot, cq) },
  { prefixes: ['snt:'], handle: (bot, cq) => require('../flows/dataHealthFlow').handleCallback(bot, cq) },
  // AGT-1 — 🤖 Agent Data Access (session-free; every tap re-checks admin).
  { prefixes: ['agk:'], handle: (bot, cq) => require('../flows/agentAccessFlow').handleCallback(bot, cq) },
  // BKP-2 — 💾 Backup (session-free; every tap re-checks admin).
  { prefixes: ['bkp:'], handle: (bot, cq) => require('../flows/backupFlow').handleCallback(bot, cq) },
  // REQ-1 — 📨 My Requests (session-free; every tap re-checks who may see what).
  { prefixes: ['myr:'], handle: (bot, cq) => require('../flows/myRequestsFlow').handleCallback(bot, cq) },
  { prefixes: ['apz:'], handle: (bot, cq) => require('../events/approvalEvents').handleMarkDone(bot, cq) },
  { prefixes: ['abx:'], handle: (bot, cq) => require('../flows/approvalsInboxFlow').handleCallback(bot, cq) },
  // DCAT-1 — design → product-category mapping (dual-admin approval).
  { prefixes: ['dcat:'], handle: (bot, cq) => require('../flows/designCategoryFlow').handleCallback(bot, cq) },
  // MKT-2 — marketer allocations: admin flow + marketer category catalog.
  { prefixes: ['mal:'], handle: (bot, cq) => require('../flows/allocateMarketerFlow').handleCallback(bot, cq) },
  { prefixes: ['mkp:'], handle: (bot, cq) => require('../flows/marketerCatalogFlow').handleCallback(bot, cq) },
  // SHR-1 — tracked share links from the Browse Catalog card.
  { prefixes: ['shr:'], handle: (bot, cq) => require('../flows/shareFlow').handleCallback(bot, cq) },
  // SLED-1 — customer supply statement PDF (quantities only).
  { prefixes: ['sst:'], handle: (bot, cq) => require('../flows/supplyStatementFlow').handleCallback(bot, cq) },
  // PAY-1 — payment requests. `pay:done:` / `pay:dec:` are deliberately
  // SESSION-FREE: the finance head taps them on a card that arrived hours
  // earlier, long after any flow session has expired.
  { prefixes: ['pay:'], handle: (bot, cq) => require('../flows/paymentFlow').handleCallback(bot, cq) },
  // APG-1 — the approval gate's session-free chips: 🔔 Remind approvers,
  // 📋 Status, ⧉ Reject as duplicate.
  { prefixes: ['apg:'], handle: (bot, cq) => require('../services/approvalGate').handleCallback(bot, cq) },
  // People / HR flows.
  { prefixes: ['usr:'], handle: (bot, cq) => require('../flows/userAddFlow').handleCallback(bot, cq) },
  { prefixes: ['umg:'], handle: (bot, cq) => require('../flows/userManageFlow').handleCallback(bot, cq) },
  { prefixes: ['rol:'], handle: (bot, cq) => require('../flows/roleEditFlow').handleCallback(bot, cq) },
  { prefixes: ['atd:'], handle: (bot, cq) => require('../flows/attendanceFlow').handleCallback(bot, cq) },
  { prefixes: ['cmg:'], handle: (bot, cq) => require('../flows/customerMergeFlow').handleCallback(bot, cq) },
  // RMV-1 Phase B — ➖ Remove Customer / ↩️ Restore (dual-admin), owner go 23-Sep-2026.
  { prefixes: ['rmc:'], handle: (bot, cq) => require('../flows/customerRemoveFlow').handleCallback(bot, cq) },
  // PRC-1 — 💵 Payment Received.
  { prefixes: ['prc:'], handle: (bot, cq) => require('../flows/paymentReceivedFlow').handleCallback(bot, cq) },
  { prefixes: ['bgl:'], handle: (bot, cq) => require('../flows/businessGlanceFlow').handleCallback(bot, cq) },
  { prefixes: ['atd_rpt:'], handle: (bot, cq) => require('../flows/attendanceReportFlow').handleCallback(bot, cq) },
  { prefixes: ['atd_adm:'], handle: (bot, cq) => require('../flows/attendanceAdminFlow').handleCallback(bot, cq) },
  // ATT-N2 (owner go 26-Oct-2026) — 📷 Show photo / 🗑 Hide on the attendance broadcast (session-free).
  { prefixes: ['atn:'], handle: (bot, cq) => require('../services/attendanceNotify').handleCallback(bot, cq) },
  // CNET-1b — contact network (category → buyers → people, recursive).
  { prefixes: ['cn:'], handle: (bot, cq) => require('../flows/contactNetworkFlow').handleCallback(bot, cq) },
  // MORN-1 — morning digest settings (admin-only).
  { prefixes: ['rmd:'], handle: (bot, cq) => require('../flows/morningDigestFlow').handleCallback(bot, cq) },
  // SNAP-1 — photo-to-sale (bale label OCR).
  { prefixes: ['sns:'], handle: (bot, cq) => require('../flows/snapSaleFlow').handleCallback(bot, cq) },
  // RET-4 — ↩️ Return goods (customer → bale → thans → date → condition → photo).
  { prefixes: ['rn:'], handle: (bot, cq) => require('../flows/returnFlow').handleCallback(bot, cq) },
  // RET-5 — the typed multi-bale return (review → open bale → date → condition → photo → confirm).
  { prefixes: ['rb:'], handle: (bot, cq) => require('../flows/returnBundleFlow').handleCallback(bot, cq) },
  // APR-2 — ⏰ reminder controls (per-dept toggles behind approval).
  { prefixes: ['rmn:'], handle: (bot, cq) => require('../flows/reminderConfigFlow').handleCallback(bot, cq) },
  // RPT-2 — 📈 sales/supplies browser (read-only drill-down).
  { prefixes: ['sbr:'], handle: (bot, cq) => require('../flows/salesBrowserFlow').handleCallback(bot, cq) },
  // SRP-1 — 📊 Sales Report → 📆 Pick dates (start / end calendar).
  { prefixes: ['srd:'], handle: (bot, cq) => salesReportFlow.handleCallback(bot, cq) },
];

/**
 * MNU-1 — the safety net around callback dispatch.
 *
 * Branches answer as they always have (many carry real toasts and alerts, and
 * Telegram accepts only ONE answer per query, so those must win). This adds
 * the guarantee that nothing reaches the end of dispatch still spinning: any
 * query that was never answered gets an empty answer, which clears the
 * spinner without printing anything over a branch's deliberate silence.
 */
async function handleCallbackQuery(bot, callbackQuery) {
  // NAV-1 — every screen drawn for this tap carries a way back (utils/navGuard).
  bot = navGuard.wrap(bot, { chatId: callbackQuery.message && callbackQuery.message.chat && callbackQuery.message.chat.id, userId: callbackQuery.from && callbackQuery.from.id, tapped: true });
  // Install the recorder HERE, not in server.js wiring: the guarantee must
  // hold for whoever constructed the bot — production, a test harness, a
  // future entry point — and not depend on a separate file remembering to
  // opt in. install() is idempotent.
  callbackAck.install(bot);
  try {
    return await handleCallbackQueryInner(bot, callbackQuery);
  } finally {
    await callbackAck.ensureAnswered(bot, callbackQuery);
  }
}

async function handleCallbackQueryInner(bot, callbackQuery) {
  const data = (callbackQuery.data || '').trim();

  // SEC-P1 (C2): global allow-list gate for button taps — the same boundary
  // handleMessage/handleFileMessage already enforce. Without it, a revoked or
  // never-approved user (or, on an unauthenticated webhook, a forged update)
  // could drive any flow callback below. Telegram lets clients send arbitrary
  // callback_data, so per-callback checks are defence-in-depth, not the fence;
  // this is the fence.
  const cbUserId = String(callbackQuery.from?.id || '');
  if (!auth.isAllowed(cbUserId)) {
    // MYP-1 §16 — the linked class taps exactly three things: their one
    // tile, its myp: chips, and the back button (which re-renders the same
    // view). Every other callback answers view-only and does nothing.
    try {
      const linked = await require('../services/linkedAccessService').infoFor(cbUserId);
      if (linked) {
        const d = callbackQuery.data || '';
        if (d === 'act:my_products' || d === 'act:__back__') {
          try { await bot.answerCallbackQuery(callbackQuery.id); } catch (_) { /* ignore */ }
          await require('../flows/myProductsFlow').start(
            bot, callbackQuery.message.chat.id, cbUserId, linked, callbackQuery.message.message_id);
          return;
        }
        if (d.startsWith('myp:')) {
          await require('../flows/myProductsFlow').handleCallback(bot, callbackQuery);
          return;
        }
        try {
          await bot.answerCallbackQuery(callbackQuery.id, { text: 'Your access is view-only.', show_alert: true });
        } catch (_) { /* stale */ }
        return;
      }
    } catch (e) {
      try { require('../utils/logger').warn(`linked fence (cb): ${e.message}`); } catch (_) {}
    }
    try {
      await bot.answerCallbackQuery(callbackQuery.id, {
        text: 'You are not authorized to use this bot.',
        show_alert: true,
      });
    } catch { /* stale callback id — nothing to answer */ }
    return;
  }
  // ANL-1 — every authorized tap (tiles, hubs, flow steps); no-op until enabled.
  usageTracker.trackCallback(cbUserId, data);

  // Uniform flow-module delegation (see FLOW_CALLBACK_ROUTES above). All
  // route prefixes are disjoint, so at most one route can match; an
  // unhandled match falls through to the legacy chain below, exactly as
  // the old per-prefix if-blocks did.
  for (const route of FLOW_CALLBACK_ROUTES) {
    if (route.prefixes.some((p) => data.startsWith(p))) {
      const handled = await route.handle(bot, callbackQuery);
      if (handled) return;
      break;
    }
  }

  // TCSI-2 (M1): Strict/Lenient mode sub-menu under the umbrella "Add Stock
  // (CSV)" tile. We delegate to the existing flow start() of the chosen
  // mode — no duplication, no upstream modification.
  if (data.startsWith('bulkrcv:mode:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const mode = data.slice('bulkrcv:mode:'.length);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, {
      chat_id: chatId, message_id: callbackQuery.message.message_id,
    }).catch(() => {});
    if (mode === 'strict') {
      const addStockFlow = require('../flows/addStockFlow');
      await addStockFlow.start({ bot, chatId, userId: uid });
    } else if (mode === 'lenient') {
      await bulkReceiveFlow.start(bot, chatId, uid, callbackQuery.message.message_id);
    } else if (mode === 'back') {
      await bot.sendMessage(chatId, '↩️ Returned to menu. Type "Hi" to re-open the activity hub.');
    }
    return;
  }

  // USR-C2 — Pending user actions from the admin-feed notification card.
  //   pu:onboard:<telegramId>  → ack now; USR-C3 will route into Add Employee.
  //   pu:ignore:<telegramId>   → flip status=ignored, edit card to confirm.
  // IDR-4 — 👋 Pending Users queue. The two ➕ shortcuts enter the EXISTING
  // registration flows (CON-1 one door / Register Marketer) with the name
  // pre-filled, so the flow starters are injected rather than re-exported.
  if (data.startsWith('puq:')) {
    const pendingUsersFlow = require('../flows/pendingUsersFlow');
    await pendingUsersFlow.handleCallback(bot, callbackQuery, {
      startAddCustomerFlow,
      showAddCustomerPhoneStep,
      startRegisterMarketer: catalogFlows.startRegisterMarketerFlow,
      feedMarketerName: catalogFlows.handleCatalogFlowTextStep,
    });
    return;
  }

  if (data.startsWith('pu:')) {
    const adminId = String(callbackQuery.from.id);
    if (!auth.isAdmin(adminId)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.', show_alert: true });
      return;
    }
    const parts = data.split(':'); // pu, action, telegramId
    const action = parts[1];
    const targetId = parts[2] || '';
    // IDR-2 — the chosen record from the link picker above.
    if (action === 'linkcancel') {
      sessionStore.clear(adminId);
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled' });
      await bot.editMessageReplyMarkup({ inline_keyboard: [] },
        { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id }).catch(() => {});
      return;
    }
    if (action === 'link') {
      const session = sessionStore.get(adminId);
      const pick = session && session._puLink && session._puLink.options[parseInt(targetId, 10)];
      if (!pick) {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'That list expired — open the card again.', show_alert: true });
        return;
      }
      const { telegram_id: tgId, kind, who } = session._puLink;
      const { mdEscape } = require('../utils/flowKit');
      const identityService = require('../services/identityService');
      const res = await identityService.link(tgId, { type: kind, id: pick.id, name: pick.name }, adminId);
      sessionStore.clear(adminId);
      if (!res.ok) {
        await bot.answerCallbackQuery(callbackQuery.id, { text: `Failed: ${res.reason}`, show_alert: true });
        return;
      }
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Linked.' });
      // MYP-1 — access flips the moment the link lands.
      try { require('../services/linkedAccessService').invalidate(); } catch (_) { /* ignore */ }
      await bot.editMessageText(
        `✅ *${mdEscape(who)}* is ${kind === 'customer' ? 'customer' : kind === 'marketer' ? 'marketer' : 'contact'} *${mdEscape(pick.name)}*\n`
        + `🆔 \`${tgId}\` · \`${pick.id}\`\n\n`
        + '_This Telegram account is now on record for them._',
        {
          chat_id: callbackQuery.message.chat.id,
          message_id: callbackQuery.message.message_id,
          parse_mode: 'Markdown',
        }).catch(() => {});
      try {
        await auditLogRepository.append('user.identity_linked',
          { telegram_id: tgId, link_type: kind, link_id: pick.id, link_name: pick.name }, adminId);
      } catch (_) { /* best-effort */ }
      return;
    }
    const pendingUserService = require('../services/pendingUserService');
    if (action === 'ignore') {
      try { await pendingUserService.ignore(targetId, adminId); } catch (_) {}
      try {
        await bot.editMessageText(
          `🚫 *Ignored* — \`${targetId}\` will no longer prompt the admin feed.\n\n_Marked by_ ${adminId}`,
          { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id, parse_mode: 'Markdown' },
        );
      } catch (_) {}
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Ignored.' });
      return;
    }
    // IDR-2 (owner, 14-Aug-2026) — the two destinations that are NOT a
    // hire. Both bind the account in the identity register so the
    // business can reach that person on Telegram afterwards, which is the
    // whole thing that was impossible before: an arriving customer could
    // only be ignored and re-entered by hand, losing their chat forever.
    if (action === 'cust' || action === 'net' || action === 'mkt') {
      const pendingUsersRepo = require('../repositories/pendingUsersRepository');
      const pu = await pendingUsersRepo.findByTelegramId(targetId);
      if (!pu) {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Register row not found.', show_alert: true });
        return;
      }
      await bot.answerCallbackQuery(callbackQuery.id);
      await showPendingUserLinkPicker(bot, callbackQuery.message.chat.id, adminId, pu,
        action === 'cust' ? 'customer' : action === 'mkt' ? 'marketer' : 'contact');
      return;
    }
    if (action === 'onboard') {
      // USR-C3: launch the Add Employee flow with the PendingUser's
      // tg_id / name pre-filled. The flow validates and submits to the
      // dual-admin approval queue exactly like the cold-start path.
      try {
        const pendingUsersRepo = require('../repositories/pendingUsersRepository');
        const pu = await pendingUsersRepo.findByTelegramId(targetId);
        if (!pu) {
          await bot.answerCallbackQuery(callbackQuery.id, { text: 'PendingUser row not found.', show_alert: true });
          return;
        }
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Opening onboarding flow…' });
        const userAddFlow = require('../flows/userAddFlow');
        await userAddFlow.start(bot, callbackQuery.message.chat.id, adminId,
          callbackQuery.message.message_id,
          {
            telegram_id: pu.telegram_id,
            first_name: pu.first_name,
            last_name: pu.last_name,
            username: pu.username,
            source: 'pending_user',
          });
      } catch (e) {
        try { require('../utils/logger').warn(`pu:onboard failed: ${e.message}`); } catch (_) {}
        await bot.answerCallbackQuery(callbackQuery.id, { text: `Failed: ${e.message}`, show_alert: true });
      }
      return;
    }
  }

  // CUS-1 — shared customer-pick chips (search results) + payment candidates.
  if (data.startsWith('cpk:')) {
    await handleCustomerPickCallback(bot, callbackQuery);
    return;
  }
  if (data.startsWith('rpk:')) {
    await handleRecordPaymentPickCallback(bot, callbackQuery);
    return;
  }
  // CNET-2 — add-contact triage chips (destination routing at approval).
  if (data.startsWith('ctg:')) {
    await approvalEvents.handleContactTriageCallback(bot, callbackQuery);
    return;
  }
  if (data.startsWith('enr:')) {
    // ST-1 Part B + DSP-1 — tappable sale-enrichment chips
    // (customer / rate / payment / amount).
    await approvalEvents.handleEnrichmentCallback(bot, callbackQuery);
  } else if (data.startsWith('approve:')) {
    await approvalEvents.handleApprovalCallback(bot, callbackQuery, 'approve');
  } else if (data.startsWith('reject:')) {
    await approvalEvents.handleApprovalCallback(bot, callbackQuery, 'reject');
  } else if (data.startsWith('srf_rea:') || data.startsWith('srf_reas:')) {
    // SRF-6 — ✎ Assign someone else (admin, before approval).
    await approvalEvents.handleSupplyReassign(bot, callbackQuery);
  } else if (data.startsWith('srf_assign:')) {
    await approvalEvents.handleSupplyAssign(bot, callbackQuery);
  } else if (data.startsWith('srf_acc:') || data.startsWith('srf_ack:')) {
    // srf_acc:  = new Stage-3 Accept button.
    // srf_ack:  = legacy Acknowledge button kept for back-compat with
    //             messages already in users' chats from before the
    //             Accept/Decline upgrade. handleSupplyAccept handles
    //             both prefixes.
    await approvalEvents.handleSupplyAccept(bot, callbackQuery);
  } else if (data.startsWith('srf_dec:')) {
    await approvalEvents.handleSupplyDecline(bot, callbackQuery);
  } else if (data.startsWith('smc:')) {
    // Stage 1 dispatch-manager confirm/reject/show-details.
    await approvalEvents.handleDispatchManagerCallback(bot, callbackQuery);
  } else if (data.startsWith('confirm_sale:')) {
    const saleUserId = data.replace('confirm_sale:', '');
    // SEC-P1 (C3): the pending sale session belongs to `saleUserId`, but the
    // id rode in on forgeable callback_data. Only the owner of that sale may
    // confirm it — otherwise any allowed user could execute (or, below,
    // cancel) another user's pending sale by guessing their Telegram id.
    if (String(callbackQuery.from.id) !== saleUserId) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'This confirmation is not yours to make.', show_alert: true });
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Processing sale...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, {
      chat_id: callbackQuery.message.chat.id,
      message_id: callbackQuery.message.message_id,
    });
    await executeSale(bot, callbackQuery.message.chat.id, saleUserId);
  } else if (data.startsWith('cancel_sale:')) {
    const cancelUserId = data.replace('cancel_sale:', '');
    // SEC-P1 (C3): same ownership check as confirm_sale — don't let one user
    // clear another user's pending-sale session.
    if (String(callbackQuery.from.id) !== cancelUserId) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'This action is not yours to make.', show_alert: true });
      return;
    }
    // SJ-4 — sweep tracked prompts BEFORE the session clears, then fold the
    // cancel notice into the confirm card instead of stacking a new message.
    await disposeAux(bot, callbackQuery.message.chat.id, cancelUserId);
    sessionStore.clear(cancelUserId);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    try {
      await bot.editMessageText('❌ Sale cancelled. Nothing was submitted.', {
        chat_id: callbackQuery.message.chat.id,
        message_id: callbackQuery.message.message_id,
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] },
      });
    } catch (_) {
      await bot.editMessageReplyMarkup({ inline_keyboard: [] }, {
        chat_id: callbackQuery.message.chat.id,
        message_id: callbackQuery.message.message_id,
      }).catch(() => {});
      await bot.sendMessage(callbackQuery.message.chat.id, 'Sale cancelled.');
    }
  } else if (data.startsWith('approve_task:')) {
    // TSK-FIX — RETIRED with its minting site above. Old cards may still be
    // sitting in an admin's chat; they must not write. Sign-off lives on the
    // task's own card (tsk:sign:ok), which runs the state machine and queues
    // the incentive this path used to drop.
    await bot.answerCallbackQuery(callbackQuery.id, {
      text: 'This card is retired — open ⏳ Pending Sign-off to approve.',
      show_alert: true,
    });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, {
      chat_id: callbackQuery.message.chat.id,
      message_id: callbackQuery.message.message_id,
    }).catch(() => {});
  } else if (data.startsWith('inv:')) {
    const view = data.slice(4);
    const uid = String(callbackQuery.from.id);
    if (!config.access.adminIds.includes(uid)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Generating...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    try {
      const allItems = await inventoryRepository.getAll();
      // Append a hub/menu footer unless the report already carries act: nav.
      const withInvFooter = (rows) => {
        const base = Array.isArray(rows) ? rows : [];
        const hasNav = base.some((r) => Array.isArray(r) && r.some((b) =>
          b && typeof b.callback_data === 'string' && b.callback_data.startsWith('act:')));
        return hasNav ? base : [...base, menuNav.hubAndMenuFooterRow('inventory', 'Inventory')];
      };
      if (!allItems.length) {
        await bot.sendMessage(callbackQuery.message.chat.id, 'No inventory data found.',
          { reply_markup: { inline_keyboard: withInvFooter([]) } });
        return;
      }
      const report = view === 'wh'
        ? buildInventoryWarehouseReport(allItems)
        : await buildInventoryDesignReport(allItems, { userId: uid });
      await sendLong(bot, callbackQuery.message.chat.id, report.text, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: withInvFooter(report.keyboard ? report.keyboard.inline_keyboard : []) },
      });
    } catch (e) {
      logger.error('Inventory details error', e);
      await bot.sendMessage(callbackQuery.message.chat.id, `Report error: ${e.message}`,
        { reply_markup: { inline_keyboard: [menuNav.hubAndMenuFooterRow('inventory', 'Inventory')] } });
    }

  } else if (data.startsWith('sr:')) {
    const days = parseInt(data.slice(3), 10) || 7;
    const uid = String(callbackQuery.from.id);
    if (!config.access.adminIds.includes(uid)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await salesReportFlow.showGroupBy(bot, callbackQuery.message.chat.id, callbackQuery.message.message_id, uid, String(days)); // SRP-1

  } else if (data.startsWith('srg:')) {
    const groupBy = data.slice(4);
    const uid = String(callbackQuery.from.id);
    if (!config.access.adminIds.includes(uid)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' }); return; }
    const session = sessionStore.get(uid);
    const periodKey = (session && session.type === 'sales_report_period') ? session.key : '30'; // SRP-1
    sessionStore.clear(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Generating...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    try {
      const allItems = await inventoryRepository.getAll();
      const sold = allItems.filter((r) => r.status === 'sold' && r.soldTo && r.soldDate);
      const filtered = salesReportFlow.filterByPeriod(sold, periodKey);
      const periodLabel = salesReportFlow.periodLabel(periodKey);
      const report = groupBy === 'design'
        ? salesReportFlow.designReport(filtered, periodLabel, await unitDisplayService.createQtyLabeller(allItems)) // SRP-2
        : buildSalesCustomerReport(filtered, periodLabel, { periodKey });
      await sendLong(bot, callbackQuery.message.chat.id, report.text, {
        parse_mode: 'Markdown',
        ...(report.keyboard ? { reply_markup: report.keyboard } : {}),
      });
    } catch (e) {
      logger.error('Sales report error', e);
      await bot.sendMessage(callbackQuery.message.chat.id, `Report error: ${e.message}`);
    }

  /* ─── SAMPLE BUTTON FLOW: DESIGN ─── */
  } else if (data.startsWith('smd:')) {
    const val = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    if (val === '__more__') { await showSampleDesignPicker(bot, callbackQuery.message.chat.id, uid, true); return; }
    session.design = val;
    session.step = 'shade';
    sessionStore.set(uid, session);
    await maybeSendDesignPreview(bot, callbackQuery.message.chat.id, val, null, uid);
    await showSampleShadePicker(bot, callbackQuery.message.chat.id, uid, val);

  /* ─── SAMPLE BUTTON FLOW: SHADE ─── */
  } else if (data.startsWith('smsh:')) {
    const val = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    session.shade = val === '-' ? '' : val;
    session.step = 'customer';
    sessionStore.set(uid, session);
    await showSampleCustomerPicker(bot, callbackQuery.message.chat.id, uid);

  /* ─── SAMPLE BUTTON FLOW: CUSTOMER ─── */
  } else if (data.startsWith('smcu:')) {
    const val = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);

    if (val === '__more__') { await showSampleCustomerPicker(bot, chatId, uid, true); return; }
    if (val === '__new__') {
      // CON-2 — into the one door, with this sample request held.
      await startAddCustomerHeld(bot, chatId, uid);
      return;
    }
    session.customer = val;
    session.step = 'quantity';
    sessionStore.set(uid, session);
    await showSampleQuantityPicker(bot, chatId, uid);

  /* ─── SAMPLE BUTTON FLOW: QUANTITY ─── */
  } else if (data.startsWith('smq:')) {
    const val = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    if (val === '__custom__') {
      session.step = 'quantity_custom';
      sessionStore.set(uid, session);
      await bot.sendMessage(chatId, 'Enter custom quantity (number of pieces):');
      return;
    }
    session.quantity = val;
    session.step = 'type';
    sessionStore.set(uid, session);
    await showSampleTypePicker(bot, chatId, uid);

  /* ─── SAMPLE BUTTON FLOW: FOLLOW-UP QUICK ─── */
  } else if (data.startsWith('smfq:')) {
    const dateStr = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: `Follow-up: ${dateStr}` });
    session.followup_date = dateStr;
    session.step = 'confirm';
    sessionStore.set(uid, session);
    await showSampleConfirmation(bot, callbackQuery.message.chat.id, uid);

  /* ─── SAMPLE BUTTON FLOW: CALENDAR (entry + nav + pick) ─── */
  } else if (data.startsWith('smfcal:') || data.startsWith('smfnav:')) {
    const offset = parseInt(data.split(':')[1] || '0');
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    const rows = buildDatePicker('smf', offset);
    rows.push([{ text: '❌ Cancel', callback_data: 'smcanc:0' }]);
    await bot.answerCallbackQuery(callbackQuery.id);
    await _sampleRender(bot, callbackQuery.message.chat.id, uid, 'Pick follow-up date:', rows);

  } else if (data.startsWith('smfpick:')) {
    const dateStr = data.slice(8);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: `Follow-up: ${dateStr}` });
    session.followup_date = dateStr;
    session.step = 'confirm';
    sessionStore.set(uid, session);
    await showSampleConfirmation(bot, callbackQuery.message.chat.id, uid);

  /* ─── SAMPLE BUTTON FLOW: CANCEL ─── */
  } else if (data.startsWith('smcanc:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    if (session && session.flowMessageId) {
      await bot.editMessageText('❌ Sample request cancelled.', {
        chat_id: callbackQuery.message.chat.id,
        message_id: session.flowMessageId,
      }).catch(() => {});
    } else {
      await bot.sendMessage(callbackQuery.message.chat.id, '❌ Sample request cancelled.');
    }
    sessionStore.clear(uid);

  } else if (data.startsWith('smb:')) {
    // Step-by-step Back inside the Give-Sample flow.
    //   smb:design   — re-show the design picker (first step). Clears all later state.
    //   smb:shade    — re-show shade picker.
    //   smb:customer — re-show customer picker.
    //   smb:quantity — re-show quantity picker.
    //   smb:type     — re-show type picker.
    //   smb:followup — re-show follow-up date picker.
    const target = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);

    if (target === 'design') {
      delete session.design; delete session.shade; delete session.customer;
      delete session.quantity; delete session.sampleType; delete session.followupDate;
      session.step = 'design';
      sessionStore.set(uid, session);
      await showSampleDesignPicker(bot, chatId, uid);
    } else if (target === 'shade') {
      delete session.shade; delete session.customer;
      delete session.quantity; delete session.sampleType; delete session.followupDate;
      session.step = 'shade';
      sessionStore.set(uid, session);
      await showSampleShadePicker(bot, chatId, uid, session.design);
    } else if (target === 'customer') {
      delete session.customer; delete session.quantity;
      delete session.sampleType; delete session.followupDate;
      session.step = 'customer';
      sessionStore.set(uid, session);
      await showSampleCustomerPicker(bot, chatId, uid);
    } else if (target === 'quantity') {
      delete session.quantity; delete session.sampleType; delete session.followupDate;
      session.step = 'quantity';
      sessionStore.set(uid, session);
      await showSampleQuantityPicker(bot, chatId, uid);
    } else if (target === 'type') {
      delete session.sampleType; delete session.followupDate;
      session.step = 'type';
      sessionStore.set(uid, session);
      await showSampleTypePicker(bot, chatId, uid);
    } else if (target === 'followup') {
      delete session.followupDate;
      session.step = 'followup';
      sessionStore.set(uid, session);
      await showSampleFollowupPicker(bot, chatId, uid);
    }

  /* ─── ADD CUSTOMER BUTTON FLOW ─── */
  } else if (data.startsWith('accanc:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    if (session && session.flowMessageId) {
      await bot.editMessageText('❌ Add-customer flow cancelled.', {
        chat_id: callbackQuery.message.chat.id,
        message_id: session.flowMessageId,
      }).catch(() => {});
    }
    sessionStore.clear(uid);
    // CON-2 — a door opened from a sample / order / receipt hands that flow
    // back at its customer picker; nothing the person picked there is lost.
    if (session && session.type === 'add_customer_flow') {
      await returnToHeldFlow(bot, callbackQuery.message.chat.id, uid, session);
    }

  // P3 — Quick Add fast path (admin-only). Swaps the session into quick_add
  // step which expects "Name, Phone, [Address]" as a single text reply.
  } else if (data.startsWith('acquick:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    if (!config.access.adminIds.includes(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id);
    await startAddCustomerQuickAdd(bot, chatId, uid);

  } else if (data.startsWith('acb:')) {
    // Step-by-step Back inside the Add-Customer flow.
    // The session step name matches each picker; we just rewind the
    // step pointer + clear later fields, then re-render.
    const target = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);

    // CON-2 — ⬅️ Back to sample / order / receipt: leave the door for the
    // flow it was opened from. A held door has no kind step to go back to.
    if (session.held && (target === 'held' || target === 'type')) {
      if (session.flowMessageId) {
        await bot.editMessageText('⬅️ Back to your customer list.', { chat_id: chatId, message_id: session.flowMessageId }).catch(() => {});
      }
      await returnToHeldFlow(bot, chatId, uid, session);
      return;
    }
    // TRF-25 — the name already exists and is not in this person's list:
    // 📨 Name later returns to the transfer, sent "for a customer, to be named".
    if (session.held && target === 'later' && HELD_FLOWS[session.held.flow] && HELD_FLOWS[session.held.flow].carriesOn) {
      if (session.flowMessageId) {
        await bot.editMessageText('⬅️ Back to your transfer.', { chat_id: chatId, message_id: session.flowMessageId }).catch(() => {});
      }
      sessionStore.set(uid, session.held.session);
      await require('../flows/transferFlow').resumeNameLater(bot, chatId, uid);
      return;
    }

    // PRS-1 — a prospect's steps are name → phone → card → store. Going back
    // drops what was answered after the target; its kind is fixed, so a
    // stale Back-to-kind button lands on the name.
    if (session.prospect) {
      const to = target === 'card' ? 'card' : (target === 'phone' ? 'phone' : 'name');
      delete session.card; delete session.stores; delete session._storeChoices;
      if (to !== 'card') delete session.phone;
      if (to === 'name') delete session.name;
      session.step = to;
      sessionStore.set(uid, session);
      if (to === 'card') await showAddProspectCardStep(bot, chatId, uid);
      else if (to === 'phone') await showAddCustomerPhoneStep(bot, chatId, uid);
      else await showAddPersonNameStep(bot, chatId, uid);
      return;
    }

    // Wipe any field captured AT or AFTER the target step so the user
    // genuinely re-answers from there. Order: name, phone, address,
    // category, credit, terms, notes.
    // CON-1 — 'type' leads the order, so stepping back to it also drops
    // the kind (and with it the customer-only answers below).
    const order = ['type', 'name', 'phone', 'address', 'category', 'credit', 'terms', 'notes'];
    const idx = order.indexOf(target);
    if (idx >= 0) {
      for (let i = idx; i < order.length; i++) {
        const f = order[i];
        if (f === 'type') delete session.personType;
        else if (f === 'name') delete session.name;
        else if (f === 'phone') delete session.phone;
        else if (f === 'address') delete session.address;
        else if (f === 'category') delete session.category;
        else if (f === 'credit') delete session.credit_limit;
        else if (f === 'terms') delete session.payment_terms;
        else if (f === 'notes') delete session.notes;
      }
    }
    if (target === 'type' || target === 'name') delete session.fromTypedLine; // CUS-4 — now an ordinary form
    session.step = target;
    sessionStore.set(uid, session);

    if (target === 'type') {
      await showAddPersonTypePicker(bot, chatId, uid);
    } else if (target === 'name') {
      // Restart from the entry screen. _acRender shows the prompt and
      // a Cancel button; name itself is captured via free text.
      await showAddPersonNameStep(bot, chatId, uid);
    } else if (target === 'phone') {
      await showAddCustomerPhoneStep(bot, chatId, uid);
    } else if (target === 'address') {
      await showAddCustomerAddressStep(bot, chatId, uid);
    } else if (target === 'category') {
      await showAddCustomerCategoryPicker(bot, chatId, uid);
    } else if (target === 'credit') {
      await showAddCustomerCreditPicker(bot, chatId, uid);
    } else if (target === 'terms') {
      await showAddCustomerPaymentTermsStep(bot, chatId, uid);
    } else if (target === 'notes') {
      await showAddCustomerNotesStep(bot, chatId, uid);
    }

  } else if (data.startsWith('actype:')) {
    // CON-1 — the kind of person, asked first and carried to approval.
    const key = data.slice(7);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    if (!PERSON_TYPES.some((t) => t.key === key)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Unknown type.' }); return; }
    session.personType = key;
    session.step = 'name';
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    await showAddPersonNameStep(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('acskip:')) {
    const field = data.slice(7);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Skipped.' });
    if (field === 'phone' && session.prospect) {
      // PRS-1 — no phone: the business card is then the way to reach them.
      session.phone = '';
      sessionStore.set(uid, session);
      await showAddProspectCardStep(bot, callbackQuery.message.chat.id, uid);
    } else if (field === 'card' && session.prospect) {
      // PRS-1 — a prospect nobody can reach is only a name: phone OR card.
      if (!require('../services/prospectDoor').hasFollowUp(session)) {
        await showAddProspectCardStep(bot, callbackQuery.message.chat.id, uid, '⚠️ A prospect needs a phone number or a business card.');
        return;
      }
      session.card = null;
      sessionStore.set(uid, session);
      await showAddCustomerStoreStepOrConfirm(bot, callbackQuery.message.chat.id, uid);
    } else if (field === 'phone') {
      session.phone = '';
      session.step = 'address';
      sessionStore.set(uid, session);
      await showAddCustomerAddressStep(bot, callbackQuery.message.chat.id, uid);
    } else if (field === 'address') {
      session.address = '';
      sessionStore.set(uid, session);
      await showAddPersonAfterAddress(bot, callbackQuery.message.chat.id, uid);
    } else if (field === 'notes') {
      session.notes = '';
      sessionStore.set(uid, session);
      await showAddCustomerStoreStepOrConfirm(bot, callbackQuery.message.chat.id, uid); // CRM-R1
    }

  } else if (data.startsWith('acst:')) {
    // CRM-R1 — the store chip on the Add Contact door.
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    const val = data.slice(5);
    const choices = Array.isArray(session._storeChoices) ? session._storeChoices : [];
    session.stores = val === '__later__' ? [] : (choices[parseInt(val, 10)] ? [choices[parseInt(val, 10)]] : []);
    delete session._storeChoices;
    // WH-R1 — a chip of a store removed since it was drawn: the store step again.
    if (session.stores.length && !(await require('../services/warehouseRegistry').pickable(session.stores)).length) {
      delete session.stores; sessionStore.set(uid, session);
      await showAddCustomerStoreStepOrConfirm(bot, callbackQuery.message.chat.id, uid);
      return;
    }
    session.step = 'confirm';
    sessionStore.set(uid, session);
    await showAddCustomerConfirmation(bot, callbackQuery.message.chat.id, uid);
  } else if (data.startsWith('accat:')) {
    const cat = data.slice(6);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    session.category = cat;
    session.step = 'credit_limit';
    sessionStore.set(uid, session);
    await showAddCustomerCreditPicker(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('accred:')) {
    const val = data.slice(7);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    if (val === '__custom__') {
      session.step = 'credit_custom';
      sessionStore.set(uid, session);
      await bot.sendMessage(callbackQuery.message.chat.id, 'Enter custom credit limit (number, e.g. 75000):');
      return;
    }
    session.credit_limit = parseInt(val, 10) || 0;
    session.step = 'payment_terms';
    sessionStore.set(uid, session);
    await showAddCustomerPaymentTermsStep(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('acpt:')) {
    const val = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    if (val === '__custom__') {
      session.step = 'payment_terms_custom';
      sessionStore.set(uid, session);
      await bot.sendMessage(callbackQuery.message.chat.id, 'Enter custom payment terms (e.g. "Net 45", "50% advance"):');
      return;
    }
    session.payment_terms = val;
    session.step = 'notes';
    sessionStore.set(uid, session);
    await showAddCustomerNotesStep(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('acconf:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'add_customer_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Submitting...' });
    // WH-R1 — the customer's store is checked again (strict): a removed one is never sent.
    if (Array.isArray(session.stores) && session.stores.length) {
      const whReg = require('../services/warehouseRegistry');
      let removedWh;
      try { removedWh = await whReg.removedSet('strict'); } catch (_) {
        await bot.sendMessage(chatId, '⚠️ The warehouse list could not be checked just now. Nothing was sent. Tap ✅ Submit for Approval again.');
        return;
      }
      if (whReg.firstIn(removedWh, session.stores)) {
        delete session.stores; sessionStore.set(uid, session);
        await bot.sendMessage(chatId, '🏙 That store was removed. Pick another one, or place later.');
        await showAddCustomerStoreStepOrConfirm(bot, chatId, uid);
        return;
      }
    }

    // CON-1 — ONE pipeline. Every person raised here queues as
    // `add_contact`, so every approval card carries the CNET-2 triage
    // chips (🛒 Customer · 📒 Contact · 🕸 Network) whatever kind was
    // picked. The customer-only answers ride along and are used only if
    // the request lands as a customer.
    const isCust = personTypeIsCustomer(session);
    const custData = {
      name: session.name,
      phone: session.phone || '',
      address: session.address || '',
      notes: session.notes || '',
      ...(isCust ? {
        category: session.category || 'Retail',
        credit_limit: session.credit_limit || 0,
        payment_terms: session.payment_terms || 'COD',
      } : {}),
    };

    const requestId = genId();
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, audit: false, userId: uid,
      actionJSON: {
        action: 'add_contact',
        type: session.personType || 'other',
        ...custData,
        // IDR-4 — raised from a Pending user's card: on approval the
        // executor also binds this Telegram account in the identity
        // register, so "register then link" is one journey.
        ...(session.pendingTelegramId ? { pendingTelegramId: session.pendingTelegramId } : {}),
        // CRM-R1 — the provisional store; the executor writes it on approval.
        ...(Array.isArray(session.stores) && session.stores.length ? { stores: session.stores } : {}),
        // CON-2 — raised from inside a flow that is waiting on the decision.
        // TRF-25 — a transfer carries on by itself: the request only says it
        // was raised from one, and the approval writes its outcome onto it.
        ...(session.held && HELD_FLOWS[session.held.flow]
          ? (HELD_FLOWS[session.held.flow].carriesOn ? { forTransfer: true } : { resume: { flow: session.held.flow } })
          : {}),
        // PRS-1 — a prospect, and the business card kept as evidence.
        ...require('../services/prospectDoor').requestFields(session),
      },
      riskReason: 'New contact requires admin approval',
    });
    if (!raised.created) return;
    await auditLogRepository.append('approval_queued',
      { requestId, reason: 'add_contact', type: session.personType || 'other' }, uid);

    // ACA-1 (owner, 27-Nov-2026) — while one admin is enough for a new
    // customer, an admin's own customer entry is approved by that admin, on
    // the approval card every admin (the requester included) is sent below.
    const isAdminAca = config.access.adminIds.includes(uid);
    const needAca = isCust ? await require('../services/customerApprovals').count() : 1;
    const ownApprove = isCust && isAdminAca
      && await require('../services/customerApprovals').ownApprovalAllowed({ action: 'add_contact', type: session.personType || 'other' });
    let waitLine = '⏳ Waiting for admin approval.';
    if (ownApprove) {
      waitLine = '🔏 One admin is enough for a new customer — tap ✅ Approve on the card below to save it yourself, or leave it to another admin.';
    } else if (needAca >= 2) {
      waitLine = isAdminAca
        ? '⏳ Waiting for one other admin — a new customer needs two admins.'
        : '⏳ Waiting for admin approval — a new customer needs two admins.';
    }
    if (session.flowMessageId) {
      // TRF-25 — a transfer carries on under this card, so the card gets no
      // way-out footer (NAV-1 adds one to a card without buttons, and its
      // taps would end the live transfer): an empty keyboard says "none".
      const carriesOn = !!(session.held && HELD_FLOWS[session.held.flow] && HELD_FLOWS[session.held.flow].carriesOn);
      await bot.editMessageText(
        `${session.prospect ? '🆕 *Add prospect — submitted*' : '👥 *Add contact — submitted*'}\n\n${_acHeader(session)}\n\n${waitLine}\nRequest: \`${requestId}\``,
        { chat_id: chatId, message_id: session.flowMessageId, parse_mode: 'Markdown', ...(carriesOn ? { reply_markup: { inline_keyboard: [] } } : {}) },
      ).catch(() => {});
    }

    const userLabel = await getRequesterDisplayName(uid, null);
    const summary =
      `Add contact: ${custData.name} (${session.personType || 'other'})\n`
      + `Phone: ${custData.phone || '—'}\nAddress: ${custData.address || '—'}\n`
      // CON-1 — the sub-categories exist only for a customer, so they are
      // printed only for a customer (CARD-3: a line when it has something
      // to say). A worker's card is not padded with "Credit limit: ₦0".
      + (isCust
        ? `Category: ${custData.category}\nCredit limit: ${money.sale(custData.credit_limit)}\n`
          + `Payment terms: ${custData.payment_terms}\n`
        : '')
      + `Notes: ${custData.notes || '—'}`
      + (Array.isArray(session.stores) && session.stores.length ? `\nStore: ${session.stores.join(', ')} (provisional)` : '')
      + (session.pendingTelegramId
        ? `\nFrom Pending user ${session.pendingTelegramId} — account will be linked on approval`
        : '')
      + (session.held && HELD_FLOWS[session.held.flow]
        ? (HELD_FLOWS[session.held.flow].carriesOn
          ? `\n${HELD_FLOWS[session.held.flow].icon} Raised while preparing a ${HELD_FLOWS[session.held.flow].what}` // TRF-25
          : `\n${HELD_FLOWS[session.held.flow].icon} Raised from a ${HELD_FLOWS[session.held.flow].what} · on hold until approved`)
        : '')
      + (session.prospect ? '\n🆕 Prospect · no sale yet' : '')
      + (session.card && session.card.fileId ? '\n📇 Business card attached' : '')
      // ACA-1 — while the owner's switch says two, the card admins tap says so.
      + (needAca >= 2 ? '\n🔏 A customer needs two admins' : '');
    await approvalEvents.notifyAdminsApprovalRequest(bot, requestId, userLabel, summary, 'New contact requires admin approval');
    // PRS-1 — the business card follows the card to every admin (as the
    // sale doors forward their bill); the inbox keeps it as a 📇 chip.
    if (session.card && session.card.fileId) {
      try {
        await require('../services/approvalCards').forwardAttachmentsToAdmins(bot, requestId, [{
          fileId: session.card.fileId, kind: session.card.kind,
          caption: `📇 Business card · ${custData.name} · request ${require('../services/approvalCards').shortRequestRef(requestId)}`,
        }]);
      } catch (e) { logger.warn(`PRS-1 business card forward for ${requestId}: ${e.message}`); }
    }

    // CON-2 — the paused flow becomes the live one again, WAITING on this
    // request; approvalEvents.resumeHeldFlowAfterContact picks it up.
    const heldMeta = session.held && HELD_FLOWS[session.held.flow];
    // TRF-25 — a transfer does not wait: it is live again at the date step,
    // with this request's id and the name marked as waiting for approval.
    if (heldMeta && heldMeta.carriesOn && session.held.session) {
      sessionStore.set(uid, session.held.session);
      await require('../flows/transferFlow').resumeAfterNewCustomer(bot, chatId, uid, { name: custData.name, requestId });
      return;
    }
    if (heldMeta && session.held.session) {
      sessionStore.set(uid, {
        ...session.held.session, step: 'awaiting_customer_approval',
        pendingCustomerName: custData.name, customerApprovalId: requestId,
      });
      await bot.sendMessage(chatId,
        `⏳ Customer "${custData.name}" sent for admin approval.\n`
        + `Your ${heldMeta.what} is paused. It resumes automatically once an admin approves the new customer.`);
      return;
    }
    sessionStore.clear(uid);

  /* ─── BANK MANAGER: Add New Bank (prompt for text) ─── */
  } else if (data.startsWith('bkadd:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    if (!config.access.adminIds.includes(uid)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    sessionStore.set(uid, {
      type: 'add_bank_flow', step: 'bank',
      flowMessageId: callbackQuery.message.message_id,
    });
    await editOrSend(bot, chatId, callbackQuery.message.message_id,
      '🏦 *Add Bank Account*\n\n*Step 1 of 2* — enter the BANK name (reply in chat), e.g. `ZENITH`.\n\n_Next you\'ll add the account name — so two accounts at the same bank stay distinguishable at sale approval._', {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '❌ Cancel', callback_data: 'bkback:0' }]] },
    });

  /* ─── BANK MANAGER: "bank only" — finish step 2 with no account name ─── */
  } else if (data.startsWith('bkonly:')) {
    // BANK-3 — the tappable form of typing `skip`. Routed through the SAME
    // text handler so there is one submit path, not two that can drift.
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const sess = sessionStore.get(uid);
    if (!sess || sess.type !== 'add_bank_flow' || sess.step !== 'account') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'That step has expired — open Manage Banks again.', show_alert: true });
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id);
    await handleAddBankFlowText(bot, chatId, uid, 'skip');

  /* ─── BANK MANAGER: back to manager screen ─── */
  } else if (data.startsWith('bkback:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    await bot.answerCallbackQuery(callbackQuery.id);
    sessionStore.clear(uid);
    await showBankManager(bot, chatId, uid, callbackQuery.message.message_id);

  /* ─── BANK MANAGER: tap existing bank → confirm remove ─── */
  } else if (data.startsWith('bkrm:')) {
    const bankName = data.slice(5);
    const uid = String(callbackQuery.from.id);
    if (!config.access.adminIds.includes(uid)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await showBankRemoveConfirm(bot, callbackQuery.message.chat.id, bankName, callbackQuery.message.message_id);

  /* ─── BANK MANAGER: confirm remove → queue approval ─── */
  } else if (data.startsWith('bkrmc:')) {
    const bankName = data.slice(6);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    if (!config.access.adminIds.includes(uid)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Submitting...' });

    const requestId = genId();
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, audit: false, userId: uid,
      actionJSON: { action: 'remove_bank', bank_name: bankName },
      riskReason: 'Bank removal requires admin approval',
    });
    if (!raised.created) return;
    await auditLogRepository.append('approval_queued', { requestId, reason: 'remove_bank', bank: bankName }, uid);

    await editOrSend(bot, chatId, callbackQuery.message.message_id,
      `🏦 *Remove Bank — submitted*\n\nBank: *${bankName}*\n\n⏳ Waiting for admin approval.\nRequest: \`${requestId}\``, {
      parse_mode: 'Markdown',
    });
    const userLabel = await getRequesterDisplayName(uid, null);
    await approvalEvents.notifyAdminsApprovalRequest(
      bot, requestId, userLabel,
      await require('../services/approvalCards').buildRemoveBankCard({ bankName }),
      'Bank removal requires admin approval',
      config.access.adminIds.includes(uid) ? uid : undefined,
    );

  /* ─── UPDATE PRICE TAP FLOW ─── */
  } else if (data.startsWith('upcanc:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    if (session && session.flowMessageId) {
      await bot.editMessageText('❌ Update Price cancelled.', {
        chat_id: callbackQuery.message.chat.id, message_id: session.flowMessageId,
      }).catch(() => {});
    }
    sessionStore.clear(uid);

  } else if (data.startsWith('upb:')) {
    // Step-by-step Back inside the Update-Price flow.
    //   upb:design — re-show the design picker (clears all later state).
    //   upb:shade  — re-show the shade picker (clears nudge/newPrice).
    //   upb:nudge  — re-show the nudge/custom-price picker (clears newPrice).
    const target = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'update_price_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);

    if (target === 'design') {
      delete session.design;
      delete session.shade;
      delete session.currentPrice;
      delete session.newPrice;
      session.step = 'design';
      sessionStore.set(uid, session);
      await startUpdatePriceFlow(bot, chatId, uid, session.flowMessageId, session.page);
    } else if (target === 'shade') {
      delete session.shade;
      delete session.currentPrice;
      delete session.newPrice;
      session.step = 'shade';
      sessionStore.set(uid, session);
      await showUpdatePriceShadePicker(bot, chatId, uid);
    } else if (target === 'nudge') {
      delete session.newPrice;
      session.step = 'nudge';
      sessionStore.set(uid, session);
      await showUpdatePriceNudgePicker(bot, chatId, uid);
    }

  } else if (data.startsWith('uppg:')) {
    // PGN-1 — a page of the Update Price design list, redrawn in place.
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'update_price_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await startUpdatePriceFlow(bot, callbackQuery.message.chat.id, uid,
      session.flowMessageId || callbackQuery.message.message_id, parseInt(data.slice(5), 10) || 0);

  } else if (data.startsWith('upd:')) {
    const design = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'update_price_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    session.design = design;
    session.step = 'shade';
    sessionStore.set(uid, session);
    // PRICE-VIS-C1 — sample photo guardrail. maybeSendDesignPreview returns
    // false when no active DesignAssets card exists, in which case we warn
    // (non-blocking) at the next step rather than silently letting the
    // admin re-price the wrong batch.
    const preview = await maybeSendDesignPreview(bot, callbackQuery.message.chat.id, design, null, uid);
    const refreshed = sessionStore.get(uid) || session;
    refreshed.sampleOnFile = !!preview;
    sessionStore.set(uid, refreshed);
    await showUpdatePriceShadePicker(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('ups:')) {
    const shade = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'update_price_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    session.shade = shade;
    session.step = 'nudge';
    sessionStore.set(uid, session);
    await showUpdatePriceNudgePicker(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('upn:')) {
    const val = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'update_price_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    if (val === '__custom__') {
      session.step = 'price_custom';
      sessionStore.set(uid, session);
      await bot.sendMessage(chatId, 'Enter the new price per yard (number, e.g. 1500):');
      return;
    }
    const n = parseFloat(val);
    if (!Number.isFinite(n) || n <= 0) { await bot.sendMessage(chatId, 'Invalid price.'); return; }
    session.newPrice = n;
    session.step = 'confirm';
    sessionStore.set(uid, session);
    await showUpdatePriceConfirm(bot, chatId, uid);

  } else if (data.startsWith('upconf:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'update_price_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Submitting...' });
    const filters = { design: session.design };
    if (session.shade && session.shade !== '__all__') filters.shade = session.shade;
    const requestId = genId();
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, audit: false, userId: uid,
      actionJSON: { action: 'update_price', filters, price: session.newPrice },
      riskReason: '2nd admin approval required for price update',
    });
    if (!raised.created) return;
    await auditLogRepository.append('approval_queued', { requestId, reason: 'price_update_approval', via: 'tap_flow' }, uid);
    const shadeLabel = session.shade === '__all__' ? 'All shades' : session.shade;
    if (session.flowMessageId) {
      await bot.editMessageText(
        `💲 *Update Price — submitted*\n\nDesign: *${session.design}*\nShade: *${shadeLabel}*\nNew: *${money.saleRate(session.newPrice)}*\n\n⏳ Waiting for 2nd-admin approval.\nRequest: \`${requestId}\``,
        { chat_id: chatId, message_id: session.flowMessageId, parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [menuNav.hubAndMenuFooterRow('finance', 'Finance')] } },
      ).catch(() => {});
    }
    const userLabel = await getRequesterDisplayName(uid, null);
    const summary = `Price Update Request\n${session.design}${session.shade !== '__all__' ? ' Shade ' + session.shade : ''}\nNew price: ${money.saleRate(session.newPrice)}\nRequested by: ${userLabel}`;
    await approvalEvents.notifyAdminsApprovalRequest(bot, requestId, userLabel, summary, '2nd admin approval required');
    sessionStore.clear(uid);

  /* ─── TRANSFER PACKAGE TAP FLOW ─── */
  } else if (data.startsWith('rtcanc:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    if (session && session.flowMessageId) {
      await bot.editMessageText('❌ Return Than cancelled.', {
        chat_id: callbackQuery.message.chat.id, message_id: session.flowMessageId,
      }).catch(() => {});
    }
    sessionStore.clear(uid);

  } else if (data.startsWith('rtb:')) {
    // Step-by-step Back inside the Return-Than flow.
    //   rtb:package — re-show the Bale picker (clears the previously picked Bale + than).
    //   rtb:than    — re-show the than picker for the same Bale (clears thanNo).
    const target = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'return_than_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);

    if (target === 'package') {
      delete session.packageNo;
      delete session.warehouse;
      delete session.thanNo;
      delete session.design;
      delete session.shade;
      session.step = 'package';
      sessionStore.set(uid, session);
      await startReturnThanFlow(bot, chatId, uid, session.flowMessageId);
    } else if (target === 'than') {
      delete session.thanNo;
      session.step = 'than';
      sessionStore.set(uid, session);
      await showReturnThanThanPicker(bot, chatId, uid);
    }

  } else if (data.startsWith('rtp:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'return_than_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    // TRF-INT4 — chips are indexes into the session's (warehouse, bale)
    // list, so the tap must come from THIS session's card: an older picker
    // (or a pre-index-era rtp:<number> card) indexed against the live list
    // would silently select a different physical bale.
    if (session.flowMessageId && session.flowMessageId !== callbackQuery.message.message_id) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Card expired — open Return Than again.' });
      return;
    }
    const picked = (session._pkgOptions || [])[parseInt(data.slice(4), 10)];
    if (!picked) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Expired — start again.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    session.packageNo = picked.pkg;
    session.warehouse = picked.warehouse;
    session.step = 'than';
    sessionStore.set(uid, session);
    await showReturnThanThanPicker(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('rth:')) {
    const thanNo = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'return_than_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    session.thanNo = thanNo;
    session.step = 'confirm';
    sessionStore.set(uid, session);
    await showReturnThanConfirm(bot, callbackQuery.message.chat.id, uid);

  } else if (data.startsWith('rtconf:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'return_than_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Submitting...' });
    // Returns require approval from a different admin than the requester.
    // Mirror the wording used by the NL path (requireApproval) so admin
    // requesters see "2nd admin" and employee requesters see "admin".
    const isAdm = config.access.adminIds.includes(uid);
    const approverLabel = isAdm ? '2nd admin' : 'admin';
    const riskReason = `All return operations require ${approverLabel} approval.`;
    const requestId = genId();
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, audit: false, userId: uid,
      actionJSON: { action: 'return_than', packageNo: session.packageNo, thanNo: session.thanNo, warehouse: session.warehouse || '' },
      riskReason,
    });
    if (!raised.created) return;
    await auditLogRepository.append('approval_queued', { requestId, reason: 'return_than', via: 'tap_flow' }, uid);
    if (session.flowMessageId) {
      await bot.editMessageText(
        `↩️ *Return Than — submitted*\n\nBale: *${session.packageNo}* · Than: *#${session.thanNo}*\n\n⏳ Waiting for ${approverLabel} approval.\nRequest: \`${requestId}\``,
        { chat_id: chatId, message_id: session.flowMessageId, parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [menuNav.hubAndMenuFooterRow('stock_move', 'Move Stock')] } },
      ).catch(() => {});
    }
    const userLabel = await getRequesterDisplayName(uid, null);
    const summary = `Return Than\nBale: ${session.packageNo}\nThan: ${session.thanNo}\nDesign: ${session.design || '?'} ${session.shade || ''}${session.warehouse ? `\nWarehouse: ${session.warehouse}` : ''}`;
    // Exclude the requester from the broadcast so an admin can't approve
    // their own return request. The other admin(s) still get it.
    const excludeId = isAdm ? uid : undefined;
    await approvalEvents.notifyAdminsApprovalRequest(bot, requestId, userLabel, summary, riskReason, excludeId);
    sessionStore.clear(uid);

  /* ─── LEGACY: existing text-started sample flow customer pick (kept for back-compat) ─── */
  } else if (data.startsWith('smpc:')) {
    const val = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    if (val === '__new__') {
      session.step = 'customer_new';
      sessionStore.set(uid, session);
      await bot.sendMessage(callbackQuery.message.chat.id, 'Enter new customer name:');
    } else {
      session.customer = val;
      session.step = 'type';
      sessionStore.set(uid, session);
      await bot.sendMessage(callbackQuery.message.chat.id, `Customer: *${val}*\n\nSelect sample type:`, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[
          { text: 'Type A', callback_data: 'smpt:A' },
          { text: 'Type B', callback_data: 'smpt:B' },
          { text: 'Type C', callback_data: 'smpt:C' },
        ]] },
      });
    }

  } else if (data.startsWith('smpt:')) {
    const sType = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);

    session.sample_type = sType;
    sessionStore.set(uid, session);

    // Button-flow path → after type → follow-up picker (edit in place)
    if (session.flowMessageId) {
      session.step = 'followup';
      sessionStore.set(uid, session);
      await showSampleFollowupPicker(bot, callbackQuery.message.chat.id, uid);
    } else {
      // Legacy text-flow path → ask for qty in text
      await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id }).catch(() => {});
      session.step = 'quantity';
      sessionStore.set(uid, session);
      await bot.sendMessage(callbackQuery.message.chat.id, `Type: *${sType}*\n\nHow many sample pieces?`, { parse_mode: 'Markdown' });
    }

  } else if (data.startsWith('smpconf:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'sample_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Submitting...' });
    if (session.flowMessageId) {
      await bot.editMessageText(`🧪 *Give Sample — submitted*\n\n${_sampleHeader(session)}\n\n⏳ Waiting for admin approval.`, {
        chat_id: callbackQuery.message.chat.id,
        message_id: session.flowMessageId,
        parse_mode: 'Markdown',
      }).catch(() => {});
    } else {
      await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id }).catch(() => {});
    }
    const requestId = genId();
    // APU-2: canonical DD-MMM-YYYY date (owner mandate 14-Jul) and the
    // card reason matches the queued riskReason.
    const summary = `Sample Request\nDesign: ${session.design}${session.shade ? ' Shade ' + session.shade : ''}\nType: ${session.sample_type}\nCustomer: ${session.customer}\nQty: ${session.quantity} pcs\nFollow-up: ${fmtDate(session.followup_date)}`;
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, audit: false, userId: uid,
      actionJSON: { action: 'give_sample', design: session.design, shade: session.shade, sample_type: session.sample_type, customer: session.customer, quantity: session.quantity, followup_date: session.followup_date },
      riskReason: 'Sample requires admin approval',
    });
    if (!raised.created) return;
    await auditLogRepository.append('approval_queued', { requestId, reason: 'sample_approval' }, uid);
    const userLabel = await getRequesterDisplayName(uid, null);
    await approvalEvents.notifyAdminsApprovalRequest(bot, requestId, userLabel, summary, 'Sample requires admin approval',
      config.access.adminIds.includes(uid) ? uid : undefined);
    await bot.sendMessage(callbackQuery.message.chat.id, `⏳ Sample request submitted for admin approval.\nRef: ${shortRequestRef(requestId)}`);
    sessionStore.clear(uid);

  } else if (data.startsWith('smpcanc:')) {
    const uid = String(callbackQuery.from.id);
    sessionStore.clear(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    await bot.sendMessage(callbackQuery.message.chat.id, 'Sample request cancelled.');

  } else if (data.startsWith('sd:')) {
    const view = data.slice(3);
    const uid = String(callbackQuery.from.id);
    const isAdminUser = config.access.adminIds.includes(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: view === 'design' ? 'Select sub-view...' : 'Generating report...' });

    // SDD-1 — the flat Warehouse-wise dump is replaced by the tappable
    // warehouse → date → customer → design drill (owner sketch 24-Jul).
    if (view === 'warehouse') {
      await require('../flows/supplyDetailsFlow').start(bot, callbackQuery.message.chat.id, uid, callbackQuery.message.message_id);
      return;
    }

    if (view === 'design') {
      await editOrSend(bot, callbackQuery.message.chat.id, callbackQuery.message.message_id,
        '📦 *Design Wise — Select view:*', {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          [{ text: '📦 Summary', callback_data: 'sdv:design_summary' }, { text: '📅 Date-wise', callback_data: 'sdv:design_datewise' }],
          menuNav.backToMenuRow(),
        ] },
      });
      return;
    }

    // Terminal view: wipe the keyboard so the selector can't be re-tapped;
    // the actual (long) report will post as a new message below.
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id }).catch(() => {});

    try {
      const sold = await getSoldItems();
      if (!sold.length) {
        await bot.sendMessage(callbackQuery.message.chat.id, 'No sold items found in inventory.');
        return;
      }
      let report;
      if (view === 'customer') report = buildCustomerWiseReport(sold, isAdminUser);
      else if (view === 'warehouse') report = buildWarehouseWiseReport(sold, isAdminUser);
      else { await bot.sendMessage(callbackQuery.message.chat.id, 'Unknown view.'); return; }
      await sendLong(bot, callbackQuery.message.chat.id, report.text, {
        parse_mode: 'Markdown',
        ...(report.keyboard ? { reply_markup: report.keyboard } : {}),
      });
    } catch (e) {
      logger.error('Supply details report error', e);
      await bot.sendMessage(callbackQuery.message.chat.id, `Report error: ${e.message}`);
    }

  } else if (data.startsWith('sdv:')) {
    const subView = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const isAdminUser = config.access.adminIds.includes(uid);
    // SDG-1 — the flat Date-wise dump is replaced by the tappable
    // design → date → customer → bale-numbers drill (owner, 25-Jul).
    // The Summary sub-view keeps its existing report.
    if (subView === 'design_datewise') {
      await bot.answerCallbackQuery(callbackQuery.id).catch(() => {});
      await require('../flows/supplyDetailsDesignFlow')
        .start(bot, callbackQuery.message.chat.id, uid, callbackQuery.message.message_id);
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Generating report...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    try {
      const sold = await getSoldItems();
      if (!sold.length) {
        await bot.sendMessage(callbackQuery.message.chat.id, 'No sold items found in inventory.');
        return;
      }
      let report;
      if (subView === 'design_summary') report = buildDesignWiseReport(sold, isAdminUser);
      else if (subView === 'design_datewise') report = buildDesignDateWiseReport(sold, isAdminUser);
      else { await bot.sendMessage(callbackQuery.message.chat.id, 'Unknown view.'); return; }
      await sendLong(bot, callbackQuery.message.chat.id, report.text, {
        parse_mode: 'Markdown',
        ...(report.keyboard ? { reply_markup: report.keyboard } : {}),
      });
    } catch (e) {
      logger.error('Supply details report error', e);
      await bot.sendMessage(callbackQuery.message.chat.id, `Report error: ${e.message}`);
    }

  } else if (data.startsWith('od:')) {
    const design = data.slice(3);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    session.design = design;
    session.shade = '';
    session.step = 'customer';
    sessionStore.set(uid, session);
    await maybeSendDesignPreview(bot, callbackQuery.message.chat.id, design, null, uid);
    let customerNames = await transactionsRepo.getCustomersByDesign(design);
    let label = 'past buyers shown';
    if (!customerNames.length) {
      const customersRepo = require('../repositories/customersRepository');
      const allCust = await customersRepo.getAll();
      customerNames = allCust.filter((c) => c.status === 'Active' && c.name).map((c) => c.name);
      if (customerNames.length) label = 'registered customers shown';
    }
    const rows = [];
    for (let i = 0; i < customerNames.length; i += 2) {
      const row = [{ text: customerNames[i], callback_data: `oc:${customerNames[i].slice(0, 50)}` }];
      if (customerNames[i + 1]) row.push({ text: customerNames[i + 1], callback_data: `oc:${customerNames[i + 1].slice(0, 50)}` });
      rows.push(row);
    }
    if (rows.length > 20) rows.splice(20);
    rows.push([{ text: '➕ New customer', callback_data: 'oc:__new__' }]);
    rows.push([
      { text: '⬅️ Back', callback_data: 'obb:design' },
      { text: '❌ Cancel', callback_data: 'ocanc:1' },
    ]);
    await bot.sendMessage(callbackQuery.message.chat.id, `Design: *${design}*\n\nSelect customer (${label}):`, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });

  } else if (data.startsWith('oc:')) {
    const val = data.slice(3);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id });
    if (val === '__new__') {
      // CON-2 — into the one door, with this order held.
      await startAddCustomerHeld(bot, chatId, uid);
    } else {
      session.customer = val;
      session.step = 'quantity';
      sessionStore.set(uid, session);
      await bot.sendMessage(chatId, `Customer: *${val}*\n\nPick quantity:`, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          [
            { text: '1 Bale',  callback_data: 'oq:1' },
            { text: '2 Bales', callback_data: 'oq:2' },
            { text: '5 Bales', callback_data: 'oq:5' },
            { text: '10 Bales', callback_data: 'oq:10' },
          ],
          [{ text: '✏️ Custom', callback_data: 'oq:__custom__' }],
          [
            { text: '⬅️ Back', callback_data: 'obb:customer' },
            { text: '❌ Cancel', callback_data: 'ocanc:1' },
          ],
        ] },
      });
    }

  } else if (data.startsWith('oq:')) {
    const val = data.slice(3);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    if (val === '__custom__') {
      session.step = 'quantity_custom';
      sessionStore.set(uid, session);
      await bot.sendMessage(chatId, 'Enter custom quantity (number of Bales):');
      return;
    }
    session.quantity = val;
    session.step = 'salesperson';
    sessionStore.set(uid, session);
    await showOrderSalespersonPicker(bot, chatId, uid);

  } else if (data.startsWith('os:')) {
    const spId = data.slice(3);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    if (spId === '__direct__') {
      // SRF-SP2 — no seller: the customer came on their own, or the admin
      // raised it on their behalf. The NAME is the exact value every sale
      // door stores. The ID is the submitter's own: an order's whole
      // lifecycle (the Accept card, oacc:, odel:, the delivery picker, the
      // day-before reminder) is keyed on salesperson_id, so a blank id would
      // leave the order pending_accept forever with nobody able to close it
      // — the one who raised it fulfils it.
      session.salesperson_id = uid;
      session.salesperson_name = 'Customer direct';
    } else if (spId === '__me__') {
      // SRF-SP2 — an admin without a Users row sold it themselves.
      session.salesperson_id = uid;
      session.salesperson_name = await getRequesterDisplayName(uid, callbackQuery);
    } else {
      const spUser = await usersRepository.findByUserId(spId);
      session.salesperson_id = spId;
      session.salesperson_name = spUser ? spUser.name : spId;
    }
    session.step = 'payment';
    sessionStore.set(uid, session);
    await bot.sendMessage(callbackQuery.message.chat.id, `Salesperson: *${session.salesperson_name}*\n\nPayment status:`, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [
        [{ text: '💰 PAID', callback_data: 'op:PAID' }, { text: '📝 UNPAID', callback_data: 'op:UNPAID' }],
        [
          { text: '⬅️ Back', callback_data: 'obb:salesperson' },
          { text: '❌ Cancel', callback_data: 'ocanc:1' },
        ],
      ] },
    });

  } else if (data.startsWith('op:')) {
    const pay = data.slice(3);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    session.payment_status = pay;
    session.step = 'date';
    sessionStore.set(uid, session);
    const nextMon = nextWeekday(1);
    const nextFri = nextWeekday(5);
    const today = todayInLagos();  // TIME-1 — Lagos day, and shown in house format
    await bot.sendMessage(callbackQuery.message.chat.id, 'Schedule supply date:', {
      reply_markup: { inline_keyboard: [
        [{ text: `📅 Today (${fmtDate(today)})`, callback_data: 'odt:today' }],
        [{ text: `📅 Next Monday (${fmtDate(nextMon)})`, callback_data: 'odt:mon' }, { text: `📅 Next Friday (${fmtDate(nextFri)})`, callback_data: 'odt:fri' }],
        [{ text: '✏️ Custom date', callback_data: 'odt:custom' }],
        [
          { text: '⬅️ Back', callback_data: 'obb:payment' },
          { text: '❌ Cancel', callback_data: 'ocanc:1' },
        ],
      ] },
    });

  } else if (data.startsWith('odt:')) {
    const val = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    if (val === 'today') {
      session.scheduled_date = todayInLagos();  // TIME-1 — Lagos day
    } else if (val === 'mon') {
      session.scheduled_date = nextWeekday(1);
    } else if (val === 'fri') {
      session.scheduled_date = nextWeekday(5);
    } else if (val === 'custom') {
      // Show calendar picker instead of free-text date prompt.
      const rows = buildDatePicker('odc', 0);
      rows.push([{ text: '❌ Cancel', callback_data: 'ocanc:1' }]);
      await bot.editMessageText('📅 Pick scheduled supply date:', {
        chat_id: chatId, message_id: callbackQuery.message.message_id,
        reply_markup: { inline_keyboard: rows },
      }).catch(async () => {
        await bot.sendMessage(chatId, '📅 Pick scheduled supply date:', { reply_markup: { inline_keyboard: rows } });
      });
      return;
    }
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    session.step = 'confirm';
    sessionStore.set(uid, session);
    await showOrderSummary(bot, chatId, session);

  } else if (data.startsWith('odcnav:')) {
    // Calendar month navigation for order-flow date picker.
    const offset = parseInt(data.replace('odcnav:', ''));
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    const rows = buildDatePicker('odc', offset);
    rows.push([{ text: '❌ Cancel', callback_data: 'ocanc:1' }]);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: rows }, {
      chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id,
    }).catch(() => {});

  } else if (data.startsWith('odcpick:')) {
    const dateStr = data.slice(8);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: `Date: ${dateStr}` });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, {
      chat_id: chatId, message_id: callbackQuery.message.message_id,
    }).catch(() => {});
    session.scheduled_date = dateStr;
    session.step = 'confirm';
    sessionStore.set(uid, session);
    await showOrderSummary(bot, chatId, session);

  } else if (data.startsWith('oconf:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Creating order...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    const saved = await ordersRepo.append({
      design: session.design,
      shade: session.shade || '',
      customer: session.customer,
      quantity: session.quantity,
      salesperson_id: session.salesperson_id,
      salesperson_name: session.salesperson_name,
      payment_status: session.payment_status,
      scheduled_date: session.scheduled_date,
      status: 'pending_accept',
      created_by: uid,
    });
    sessionStore.clear(uid);
    await bot.sendMessage(callbackQuery.message.chat.id, `✅ Order *${saved.order_id}* created and sent to ${session.salesperson_name} for acceptance.`, { parse_mode: 'Markdown' });
    // T2: notify admins that an order was proposed. The creator (uid) is
    // excluded so admins who created the order themselves don't get a
    // duplicate echo of what they just did.
    await adminFeed.notify(bot, 'order.created',
      `🆕 *New order proposed*\n\nOrder: *${saved.order_id}*\nDesign: ${session.design}\nCustomer: ${session.customer}\nQuantity: ${session.quantity}\nPayment: ${session.payment_status}\nScheduled: ${session.scheduled_date}\nSalesperson: ${session.salesperson_name}\n\n_Awaiting acceptance._`,
      { parse_mode: 'Markdown' }, { excludeUserId: uid });
    try {
      const orderMsg = `📦 *New Supply Order Assigned*\n\nOrder: *${saved.order_id}*\nDesign: ${session.design}\nCustomer: ${session.customer}\nQuantity: ${session.quantity}\nPayment: ${session.payment_status}\nScheduled Date: ${session.scheduled_date}\n\nPlease accept this order:`;
      await bot.sendMessage(session.salesperson_id, orderMsg, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[{ text: '✅ Accept Order', callback_data: `oacc:${saved.order_id}` }]] },
      });
    } catch (e) {
      logger.error(`Failed to notify employee ${session.salesperson_id} about order ${saved.order_id}`, e.message);
      await bot.sendMessage(callbackQuery.message.chat.id, `⚠️ Could not notify ${session.salesperson_name}. Please inform them manually about order ${saved.order_id}.`);
    }

  } else if (data.startsWith('ocanc:')) {
    const uid = String(callbackQuery.from.id);
    sessionStore.clear(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    await bot.sendMessage(callbackQuery.message.chat.id, 'Order creation cancelled.', {
      reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
    });

  } else if (data.startsWith('obb:')) {
    // Step-by-step Back inside the Order-creation flow.
    // Order flow uses fresh sends for each step (no in-place edits), so
    // each Back tap simply rewinds session.step + clears later fields,
    // hides the current message's keyboard, and re-renders the prior
    // step as a new message.
    const target = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'order_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

    if (target === 'design') {
      delete session.design; delete session.customer;
      delete session.quantity; delete session.salesperson_id; delete session.salesperson_name;
      delete session.payment_status; delete session.scheduled_date;
      session.step = 'design';
      sessionStore.set(uid, session);
      await startOrderFlow(bot, chatId, uid);
    } else if (target === 'customer') {
      delete session.customer; delete session.quantity;
      delete session.salesperson_id; delete session.salesperson_name;
      delete session.payment_status; delete session.scheduled_date;
      session.step = 'customer';
      sessionStore.set(uid, session);
      // Re-render customer picker from scratch (mirrors `od:` branch).
      let customerNames = await transactionsRepo.getCustomersByDesign(session.design);
      let label = 'past buyers shown';
      if (!customerNames.length) {
        const customersRepo = require('../repositories/customersRepository');
        const allCust = await customersRepo.getAll();
        customerNames = allCust.filter((c) => c.status === 'Active' && c.name).map((c) => c.name);
        if (customerNames.length) label = 'registered customers shown';
      }
      const rows = [];
      for (let i = 0; i < customerNames.length; i += 2) {
        const row = [{ text: customerNames[i], callback_data: `oc:${customerNames[i].slice(0, 50)}` }];
        if (customerNames[i + 1]) row.push({ text: customerNames[i + 1], callback_data: `oc:${customerNames[i + 1].slice(0, 50)}` });
        rows.push(row);
      }
      if (rows.length > 20) rows.splice(20);
      rows.push([{ text: '➕ New customer', callback_data: 'oc:__new__' }]);
      rows.push([
        { text: '⬅️ Back', callback_data: 'obb:design' },
        { text: '❌ Cancel', callback_data: 'ocanc:1' },
      ]);
      await bot.sendMessage(chatId, `Design: *${session.design}*\n\nSelect customer (${label}):`, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
    } else if (target === 'quantity') {
      delete session.quantity; delete session.salesperson_id; delete session.salesperson_name;
      delete session.payment_status; delete session.scheduled_date;
      session.step = 'quantity';
      sessionStore.set(uid, session);
      await bot.sendMessage(chatId, `Customer: *${session.customer}*\n\nPick quantity:`, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          [
            { text: '1 Bale',  callback_data: 'oq:1' },
            { text: '2 Bales', callback_data: 'oq:2' },
            { text: '5 Bales', callback_data: 'oq:5' },
            { text: '10 Bales', callback_data: 'oq:10' },
          ],
          [{ text: '✏️ Custom', callback_data: 'oq:__custom__' }],
          [
            { text: '⬅️ Back', callback_data: 'obb:customer' },
            { text: '❌ Cancel', callback_data: 'ocanc:1' },
          ],
        ] },
      });
    } else if (target === 'salesperson') {
      delete session.salesperson_id; delete session.salesperson_name;
      delete session.payment_status; delete session.scheduled_date;
      session.step = 'salesperson';
      sessionStore.set(uid, session);
      await showOrderSalespersonPicker(bot, chatId, uid);
    } else if (target === 'payment') {
      delete session.payment_status; delete session.scheduled_date;
      session.step = 'payment';
      sessionStore.set(uid, session);
      await bot.sendMessage(chatId, `Salesperson: *${session.salesperson_name}*\n\nPayment status:`, {
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          [{ text: '💰 PAID', callback_data: 'op:PAID' }, { text: '📝 UNPAID', callback_data: 'op:UNPAID' }],
          [
            { text: '⬅️ Back', callback_data: 'obb:salesperson' },
            { text: '❌ Cancel', callback_data: 'ocanc:1' },
          ],
        ] },
      });
    }

  } else if (data.startsWith('oacc:')) {
    const orderId = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const order = await ordersRepo.getById(orderId);
    if (!order) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Order not found.' }); return; }
    if (order.salesperson_id !== uid) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'This order is not assigned to you.' }); return; }
    if (order.status !== 'pending_accept') { await bot.answerCallbackQuery(callbackQuery.id, { text: `Order already ${order.status}.` }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Accepting...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    await ordersRepo.updateStatus(orderId, 'accepted', { accepted_at: new Date().toISOString() });
    await bot.sendMessage(callbackQuery.message.chat.id, `✅ You accepted order *${orderId}*.\n\nDesign: ${order.design}\nCustomer: ${order.customer}\nQty: ${order.quantity}\nScheduled: ${order.scheduled_date}\n\nYou'll get a reminder 1 day before. Mark delivered with: "Delivered ${orderId}"`, { parse_mode: 'Markdown' });
    await adminFeed.notify(bot, 'order.accepted',
      `✅ *${order.salesperson_name}* accepted order *${orderId}*\n\nDesign: ${order.design} | Customer: ${order.customer}\nQty: ${order.quantity} | Date: ${order.scheduled_date}`,
      { parse_mode: 'Markdown' });

  } else if (data.startsWith('odel:')) {
    const orderId = data.slice(5);
    const uid = String(callbackQuery.from.id);
    const order = await ordersRepo.getById(orderId);
    if (!order) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Order not found.' }); return; }
    if (order.salesperson_id !== uid) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Not your order.' }); return; }
    if (order.status !== 'accepted') { await bot.answerCallbackQuery(callbackQuery.id, { text: `Order must be accepted first. Status: ${order.status}` }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Marking delivered...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    await ordersRepo.updateStatus(orderId, 'delivered', { delivered_at: new Date().toISOString() });
    await bot.sendMessage(callbackQuery.message.chat.id, `✅ Order *${orderId}* marked as delivered.`, { parse_mode: 'Markdown' });
    await adminFeed.notify(bot, 'order.delivered',
      `📦 Order *${orderId}* has been delivered.\n\nDesign: ${order.design}\nCustomer: ${order.customer}\nQty: ${order.quantity}\nDelivered by: ${order.salesperson_name}`,
      { parse_mode: 'Markdown' });

  // ─── Receipt Flow Callbacks ─────────────────────────────────────────────
  } else if (data.startsWith('rcc:')) {
    const val = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'receipt_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    if (val === '__more__') {
      // In-place expand to full customer list.
      await showReceiptCustomerPicker(bot, chatId, uid, true, callbackQuery.message.message_id);
      return;
    }
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    if (val === '__new__') {
      // CON-2 — into the one door, with this receipt upload held.
      await startAddCustomerHeld(bot, chatId, uid);
    } else {
      session.customer = val;
      session.step = 'amount';
      sessionStore.set(uid, session);
      await bot.sendMessage(chatId, `Customer: *${val}*\n\nEnter the payment amount received (NGN):`, { parse_mode: 'Markdown' });
    }

  } else if (data.startsWith('rccanc:')) {
    const uid = String(callbackQuery.from.id);
    sessionStore.clear(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled.' });
    await bot.editMessageText('❌ Receipt upload cancelled.', {
      chat_id: callbackQuery.message.chat.id,
      message_id: callbackQuery.message.message_id,
      reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
    }).catch(() => {});

  } else if (data.startsWith('rcb:')) {
    const bank = data.slice(4);
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'receipt_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });
    session.bank_account = bank;
    session.step = 'file';
    const displayName = await getRequesterDisplayName(uid, null);
    session.uploaded_by_id = uid;
    session.uploaded_by_name = displayName;
    sessionStore.set(uid, session);
    await bot.sendMessage(callbackQuery.message.chat.id, `Account: *${bank}*\n\nNow please send the *receipt photo or PDF*.`, { parse_mode: 'Markdown' });

  } else if (data.startsWith('rcconf:')) {
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'receipt_flow') { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Submitting...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });

    const receiptId = idGenerator.receipt();
    await receiptsRepo.append({
      receipt_id: receiptId,
      customer: session.customer,
      amount: session.amount,
      bank_account: session.bank_account,
      uploaded_by_id: session.uploaded_by_id,
      uploaded_by_name: session.uploaded_by_name,
      telegram_file_id: session.telegram_file_id,
      file_type: session.file_type,
      status: 'pending',
    });

    // APU-1 3.5: the receipts pipeline previously wrote NO audit entries.
    await auditLogRepository.append('receipt_submitted',
      { receiptId, customer: session.customer, amount: session.amount, bank: session.bank_account }, uid);

    // BR-OPS C1 — pointer for the branch daily roll-up. Receipt rows
    // start in `pending` admin-approval, but the manager still wants
    // them visible in their "today's activity" panel immediately. The
    // pointer itself logs at submission time; the receipt's own
    // approval pipeline (rcapr:* / rcrej:*) is independent.
    try {
      const branchOpsService = require('../services/branchOpsService');
      await branchOpsService.logPointer({
        kind: 'receipt_logged', userId: uid,
        ref_id: receiptId,
        subject: `Receipt: ${session.customer} · ${money.sale(session.amount)}`,
        amount: Number(session.amount) || 0,
        notes: session.bank_account || '',
      });
    } catch (_) { /* swallowed in service */ }

    const isAdmin = config.access.adminIds.includes(uid);
    const otherAdmins = config.access.adminIds.filter((id) => id !== uid);
    const summary = `🧾 Receipt Approval Pending: ${receiptId}\n\nCustomer: ${session.customer}\nAmount: ${money.sale(session.amount)}\nAccount: ${session.bank_account}\nUploaded by: ${session.uploaded_by_name} (${session.uploaded_by_id})`;

    if (isAdmin && otherAdmins.length) {
      const keyboard = { inline_keyboard: [[
        { text: '✅ Approve', callback_data: `rcapr:${receiptId}` },
        { text: '❌ Reject', callback_data: `rcrej:${receiptId}` },
      ]] };
      for (const adminId of otherAdmins) {
        try {
          await bot.sendMessage(adminId, summary, { reply_markup: keyboard });
          if (session.file_type === 'document') {
            await bot.sendDocument(adminId, session.telegram_file_id, { caption: `📄 Receipt for ${receiptId}` });
          } else {
            await bot.sendPhoto(adminId, session.telegram_file_id, { caption: `📷 Receipt for ${receiptId}` });
          }
        } catch (e) { logger.error(`Failed to notify admin ${adminId} for receipt ${receiptId}`, e.message); }
      }
      await bot.sendMessage(callbackQuery.message.chat.id, `⏳ Receipt ${receiptId} submitted for 2nd admin approval.`);
    } else {
      const keyboard = { inline_keyboard: [[
        { text: '✅ Approve', callback_data: `rcapr:${receiptId}` },
        { text: '❌ Reject', callback_data: `rcrej:${receiptId}` },
      ]] };
      for (const adminId of config.access.adminIds) {
        try {
          await bot.sendMessage(adminId, summary, { reply_markup: keyboard });
          if (session.file_type === 'document') {
            await bot.sendDocument(adminId, session.telegram_file_id, { caption: `📄 Receipt for ${receiptId}` });
          } else {
            await bot.sendPhoto(adminId, session.telegram_file_id, { caption: `📷 Receipt for ${receiptId}` });
          }
        } catch (e) { logger.error(`Failed to notify admin ${adminId} for receipt ${receiptId}`, e.message); }
      }
      await bot.sendMessage(callbackQuery.message.chat.id, `⏳ Receipt ${receiptId} submitted for admin approval.`);
    }
    sessionStore.clear(uid);

  } else if (data.startsWith('rcapr:')) {
    const receiptId = data.slice(6);
    const adminId = String(callbackQuery.from.id);
    if (!config.access.adminIds.includes(adminId)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Only admins can approve.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Approving receipt...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });

    const receipt = await receiptsRepo.getById(receiptId);
    if (!receipt) { await bot.sendMessage(callbackQuery.message.chat.id, `Receipt ${receiptId} not found.`); return; }
    if (receipt.status === 'approved') { await bot.sendMessage(callbackQuery.message.chat.id, `Receipt ${receiptId} already approved.`); return; }
    // APU-1 3.5: a rejected receipt could be approved later from any stale
    // admin card (rejected→approved flip). Decisions are final; re-upload.
    if (receipt.status === 'rejected') {
      await bot.sendMessage(callbackQuery.message.chat.id,
        `⚠️ Receipt ${receiptId} was already REJECTED — it cannot be approved from an old card. Ask ${receipt.uploaded_by_name || 'the uploader'} to submit it again.`);
      return;
    }
    // APU-1 3.5 (H1-parity): an admin may not approve their OWN receipt
    // while another admin exists to review it (mirrors the SEC-P1 guard
    // on the standard approve: pipeline).
    if (String(receipt.uploaded_by_id) === adminId && config.access.adminIds.filter((id) => id !== adminId).length) {
      await bot.sendMessage(callbackQuery.message.chat.id,
        `🚫 You uploaded receipt ${receiptId} yourself — a different admin must approve it.`);
      return;
    }

    try {
      const { buffer, filePath } = await downloadTelegramFile(bot, receipt.telegram_file_id);
      const ext = filePath.split('.').pop() || (receipt.file_type === 'document' ? 'pdf' : 'jpg');
      const fileName = `receipt_${receipt.customer.replace(/\s+/g, '_')}_${receiptId}.${ext}`;
      const mimeType = receipt.file_type === 'document' ? 'application/pdf' : 'image/jpeg';
      const { fileId: driveFileId, webViewLink } = await driveClient.uploadFile(buffer, fileName, mimeType);
      await receiptsRepo.updateDriveInfo(receiptId, driveFileId, webViewLink, adminId);
      await auditLogRepository.append('receipt_approved', { receiptId, customer: receipt.customer, amount: receipt.amount }, adminId);

      await bot.sendMessage(callbackQuery.message.chat.id,
        `✅ Receipt ${receiptId} approved.\n\n👤 ${receipt.customer}\n💰 ${money.sale(receipt.amount)}\n🏦 ${receipt.bank_account}\n📎 [View Receipt](${webViewLink})`,
        { parse_mode: 'Markdown', disable_web_page_preview: true });

      try {
        await bot.sendMessage(receipt.uploaded_by_id,
          `✅ Your receipt (${receiptId}) for ${receipt.customer} — ${money.sale(receipt.amount)} has been approved.`);
      } catch (e) { logger.error(`Failed to notify employee ${receipt.uploaded_by_id} about receipt ${receiptId}`, e.message); }
    } catch (e) {
      logger.error(`Receipt approval error for ${receiptId}`, e);
      await bot.sendMessage(callbackQuery.message.chat.id, `⚠️ Error processing receipt ${receiptId}: ${e.message}`);
    }

  } else if (data.startsWith('rcrej:')) {
    const receiptId = data.slice(6);
    const adminId = String(callbackQuery.from.id);
    if (!config.access.adminIds.includes(adminId)) { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Only admins can reject.' }); return; }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Rejecting...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id });

    // APU-1 3.5: decisions are final — a decided receipt can't be
    // re-decided from a stale card, and (H1-parity) an admin can't reject
    // their own upload while another admin exists.
    const rcCheck = await receiptsRepo.getById(receiptId);
    if (!rcCheck) { await bot.sendMessage(callbackQuery.message.chat.id, `Receipt ${receiptId} not found.`); return; }
    if (rcCheck.status && rcCheck.status !== 'pending') {
      await bot.sendMessage(callbackQuery.message.chat.id, `Receipt ${receiptId} is already ${rcCheck.status} — no change made.`);
      return;
    }
    if (String(rcCheck.uploaded_by_id) === adminId && config.access.adminIds.filter((id) => id !== adminId).length) {
      await bot.sendMessage(callbackQuery.message.chat.id,
        `🚫 You uploaded receipt ${receiptId} yourself — a different admin must decide it.`);
      return;
    }

    await receiptsRepo.updateStatus(receiptId, 'rejected');
    await auditLogRepository.append('receipt_rejected', { receiptId, customer: rcCheck.customer, amount: rcCheck.amount }, adminId);
    await bot.sendMessage(callbackQuery.message.chat.id, `❌ Receipt ${receiptId} rejected.`);

    const receipt = await receiptsRepo.getById(receiptId);
    if (receipt) {
      try {
        await bot.sendMessage(receipt.uploaded_by_id, `❌ Your receipt (${receiptId}) for ${receipt.customer} — ${money.sale(receipt.amount)} has been rejected by admin.`);
      } catch (e) { logger.error(`Failed to notify employee ${receipt.uploaded_by_id} about receipt ${receiptId} rejection`, e.message); }
    }

  /* ─── NOOP (calendar headers etc.) ─── */
  } else if (data === 'noop') {
    await bot.answerCallbackQuery(callbackQuery.id);

  /* ─── REPORT EXPAND (rxw:<reportType>[:payload]) ───────────────────────
   * Drill-down dispatcher for the compact reports. Each report ships
   * with top-N rows visible by default; tapping the inline "🔍 Show
   * all" button lands here and we re-run the underlying report builder
   * in expand mode. The new (longer) version is sent as a fresh
   * message — the original compact one stays in scrollback as a
   * concise reference.
   */
  } else if (data.startsWith('rxw:')) {
    // Callback grammar:  rxw:<reportType>:<payload>[::<flag>=<value>]
    // Flags currently supported:
    //   ::m=y / ::m=n  — Supply reports' "Show prices per row" toggle.
    // Older "::v=t|l" view-toggle suffix is gracefully ignored (kept
    // for compatibility with stale callbacks from earlier deploys).
    const rest = data.slice(4);
    const dblIdx = rest.indexOf('::');
    const head = dblIdx >= 0 ? rest.slice(0, dblIdx) : rest;
    const tail = dblIdx >= 0 ? rest.slice(dblIdx + 2) : '';
    const sepIdx = head.indexOf(':');
    const reportType = sepIdx >= 0 ? head.slice(0, sepIdx) : head;
    const payload = sepIdx >= 0 ? head.slice(sepIdx + 1) : '';
    let showRowMoney; // undefined → builder default (false)
    if (tail.startsWith('m=')) {
      const v = tail.slice(2);
      if (v === 'y') showRowMoney = true;
      else if (v === 'n') showRowMoney = false;
    }
    const isMoneyToggle = showRowMoney !== undefined;
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const isAdminUser = config.access.adminIds.includes(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: isMoneyToggle ? 'Switching prices…' : 'Expanding…' });

    try {
      switch (reportType) {
        case 'inv_w': {
          const allItems = await inventoryRepository.getAll();
          const expanded = buildInventoryWarehouseReport(allItems, { expand: payload });
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'inv_d': {
          const allItems = await inventoryRepository.getAll();
          const expanded = await buildInventoryDesignReport(allItems, { expand: payload, userId: uid });
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'sales_d': {
          const allItems = await inventoryRepository.getAll();
          const sold = allItems.filter((r) => r.status === 'sold' && r.soldTo && r.soldDate);
          const filtered = salesReportFlow.filterByPeriod(sold, payload);
          const periodLabel = salesReportFlow.periodLabel(payload);
          // SRP-2 — nothing emits this any more (every design is one line, no
          // cut); a 🔍 Show all on a card sent before 09-Oct still answers.
          const expanded = salesReportFlow.designReport(filtered, periodLabel, await unitDisplayService.createQtyLabeller(allItems));
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'sales_c': {
          const pipe = payload.indexOf('|');
          const periodKey = pipe > 0 ? payload.slice(0, pipe) : payload;
          const customer = pipe > 0 ? payload.slice(pipe + 1) : '';
          const allItems = await inventoryRepository.getAll();
          const sold = allItems.filter((r) => r.status === 'sold' && r.soldTo && r.soldDate);
          const filtered = salesReportFlow.filterByPeriod(sold, periodKey);
          const periodLabel = salesReportFlow.periodLabel(periodKey);
          const expanded = buildSalesCustomerReport(filtered, periodLabel, { expand: customer, periodKey });
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'supply_c': {
          const sold = await getSoldItems();
          // Money-toggle taps want a fresh compact render, NOT a
          // group-expanded one — pass empty expand so the top-3 +
          // "Show all" UX is preserved.
          const expandArg = isMoneyToggle ? '' : payload;
          const expanded = buildCustomerWiseReport(sold, isAdminUser, { expand: expandArg, showRowMoney });
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'supply_w': {
          const sold = await getSoldItems();
          const expandArg = isMoneyToggle ? '' : payload;
          const expanded = buildWarehouseWiseReport(sold, isAdminUser, { expand: expandArg, showRowMoney });
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'supply_ds': {
          const sold = await getSoldItems();
          const expanded = buildDesignWiseReport(sold, isAdminUser, { showRowMoney });
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'supply_dd': {
          const sold = await getSoldItems();
          const expanded = buildDesignDateWiseReport(sold, isAdminUser, { showRowMoney });
          await sendLong(bot, chatId, expanded.text, {
            parse_mode: 'Markdown',
            ...(expanded.keyboard ? { reply_markup: expanded.keyboard } : {}),
          });
          break;
        }
        case 'hist': {
          await sendCustomerHistoryReport(bot, chatId, payload, { expand: true });
          break;
        }
        case 'pat': {
          await sendCustomerPatternReport(bot, chatId, payload, { expand: true });
          break;
        }
        case 'notes': {
          await sendCustomerNotesReport(bot, chatId, payload, { expand: true });
          break;
        }
        case 'rank': {
          const page = parseInt(payload, 10) || 0;
          await sendCustomerRankingReport(bot, chatId, { page });
          break;
        }
        default:
          await bot.sendMessage(chatId, `Unknown report drill-down: ${reportType}`);
      }
    } catch (e) {
      logger.error('rxw drill-down error', e);
      await bot.sendMessage(chatId, `Couldn't expand report: ${e.message}`);
    }

  /* ─── REPORT CUSTOMER PICKER (rpt:<type>:<customerName>) ─── */
  } else if (data.startsWith('rpt:')) {
    const rest = data.slice(4);
    const sepIdx = rest.indexOf(':');
    if (sepIdx < 0) { await bot.answerCallbackQuery(callbackQuery.id); return; }
    const reportType = rest.slice(0, sepIdx);
    const payload = rest.slice(sepIdx + 1);

    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    await bot.answerCallbackQuery(callbackQuery.id);

    if (payload === '__more__') {
      await showCustomerPickerForReport(bot, chatId, reportType, true, messageId);
      return;
    }

    // Wipe the picker's keyboard so it can't be re-tapped, then run the report.
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: chatId, message_id: messageId }).catch(() => {});

    // Note: activity counts were already incremented when the user tapped
    // the hub sub-button (handled in the act: branch below). No double-count here.
    const customerName = await cbCustomerName(payload);
    if (reportType === 'history') {
      await sendCustomerHistoryReport(bot, chatId, customerName);
    } else if (reportType === 'pattern') {
      await sendCustomerPatternReport(bot, chatId, customerName);
    } else if (reportType === 'notes') {
      await sendCustomerNotesReport(bot, chatId, customerName);
    } else if (reportType === 'writenote') {
      const uid = String(callbackQuery.from.id);
      sessionStore.set(uid, { type: 'add_note_flow', step: 'note_text', customer: customerName });
      await bot.sendMessage(chatId,
        `✏️ *Add Note for ${customerName}*\n\nType the note (e.g. "prefers Shade 3", "wants bulk discount"):`,
        { parse_mode: 'Markdown' });
    } else {
      await bot.sendMessage(chatId, 'Unknown report type.');
    }

  /* ─── UNIFIED CUSTOMER DETAILS (cd:*) — M3 ─── */
  } else if (data.startsWith('cd:')) {
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);

    const rest = data.slice(3);
    const region = require('../services/customerRegion');
    const cdScope = async (map) => region.viewerRegions(uid, map.placeRegion);
    if (rest === 'pk') {
      // CRM-R1 — back to the page the viewer left, else the top.
      const nav = region.navOf(uid);
      if (nav) { const map = await region.regionMap(); await _cdList(bot, chatId, uid, messageId, nav.key, nav.page, map, await cdScope(map)); return; }
      await showCustomerDetailsPicker(bot, chatId, uid, messageId);
      return;
    }
    if (rest === 'pk:home') { await showCustomerDetailsPicker(bot, chatId, uid, messageId); return; }
    if (rest === 'pk:all') { const map = await region.regionMap(); await _cdList(bot, chatId, uid, messageId, '__all__', 0, map, await cdScope(map)); return; }
    if (rest.startsWith('rg:')) {
      const map = await region.regionMap();
      await _cdList(bot, chatId, uid, messageId, rest.slice(3), 0, map, await cdScope(map));
      return;
    }
    if (rest.startsWith('pg:')) {
      const body = rest.slice(3);
      const at = body.lastIndexOf(':');
      const key = at > 0 ? body.slice(0, at) : body;
      const n = at > 0 ? parseInt(body.slice(at + 1), 10) || 0 : 0;
      const map = await region.regionMap();
      await _cdList(bot, chatId, uid, messageId, key, n, map, await cdScope(map));
      return;
    }
    if (rest === 'bcx') {
      // PRS-1 — ✖ Close: the business card was a peek, not a chat resident.
      await bot.deleteMessage(chatId, messageId).catch(() => {});
      return;
    }
    if (rest.startsWith('bc:')) {
      // PRS-1 — 📇 Business card: the photo kept with the request that added
      // this customer, shown under the card. Region-scoped like the card.
      const customerName = await cbCustomerName(rest.slice(3));
      const c = await customersRepo.findByName(customerName);
      const map = await region.regionMap();
      if (!c || !region.mayTouch(await cdScope(map), c, map.placeRegion)) {
        await bot.sendMessage(chatId, 'That customer is not in your region.');
        return;
      }
      const card = await require('../services/prospectDoor').cardFor(c.name);
      if (!card) { await bot.sendMessage(chatId, `No business card is kept for ${c.name}.`); return; }
      const caption = `📇 Business card · ${c.name}${card.at ? ` · added ${fmtDate(card.at)}` : ''}`;
      const opts = { caption, reply_markup: { inline_keyboard: [[{ text: '✖ Close', callback_data: 'cd:bcx' }]] } };
      const asDoc = card.kind === 'document';
      try {
        if (asDoc) await bot.sendDocument(chatId, card.fileId, opts); else await bot.sendPhoto(chatId, card.fileId, opts);
      } catch (e) {
        // A stored kind can be wrong (a picture sent as a File): try the other sender.
        try {
          if (asDoc) await bot.sendPhoto(chatId, card.fileId, opts); else await bot.sendDocument(chatId, card.fileId, opts);
        } catch (e2) {
          logger.warn(`cd:bc business card for ${c.name}: ${e.message} / ${e2.message}`);
          await bot.sendMessage(chatId, 'The business card could not be shown right now. Try again in a minute.');
        }
      }
      return;
    }
    if (rest.startsWith('cs:') || rest.startsWith('css:')) {
      // CRM-R1 — re-place a prospect: admins, or the staff of their region.
      const isPick = rest.startsWith('css:');
      let idx = -1; let payload = rest.slice(3);
      if (isPick) { const b = rest.slice(4); const c1 = b.indexOf(':'); idx = parseInt(b.slice(0, c1), 10); payload = b.slice(c1 + 1); }
      const customerName = await cbCustomerName(payload);
      const c = await customersRepo.findByName(customerName);
      const map = await region.regionMap();
      const scope = await cdScope(map);
      if (!c || region.hasBought(c) || !region.mayTouch(scope, c, map.placeRegion)) {
        await renderCustomerCard(bot, chatId, messageId, customerName, 'h', uid);
        return;
      }
      // WH-R1 — a chip carries its index in the UNFILTERED list, so a store removed
      // after the chips were drawn never shifts a tap onto another store.
      const places = await _cdPlacesAll();
      const whReg = require('../services/warehouseRegistry');
      // A pick is a direct write: the mark is read strictly; a failed read changes nothing.
      let removedWh;
      try { removedWh = await whReg.removedSet(isPick ? 'strict' : 'lenient'); } catch (_) {
        await bot.sendMessage(chatId, 'Nothing was changed: the warehouse list could not be checked just now.');
        return;
      }
      const pickedGone = isPick && (!places[idx] || whReg.isIn(removedWh, places[idx]));
      if (!isPick || pickedGone) {
        const rows = [];
        const live = places.map((p, j) => j).filter((j) => !whReg.isIn(removedWh, places[j]));
        for (let i = 0; i < live.length; i += 2) {
          const chip = (j) => ({ text: `🏙 ${places[j]}`, callback_data: `cd:css:${j}:${customerName.slice(0, CB_NAME_MAX)}` });
          const row = [chip(live[i])];
          if (live[i + 1] !== undefined) row.push(chip(live[i + 1]));
          rows.push(row);
        }
        rows.push([{ text: '⬅ Back to customer', callback_data: `cd:c:${customerName.slice(0, CB_NAME_MAX)}` }]);
        await _cdSend(bot, chatId, messageId, `🏙 *Which store does ${customerName.replace(/[*_`]/g, '')} belong to?*\n_Provisional until their first sale confirms it._`, rows);
        return;
      }
      const place = places[idx];
      if (place) {
        try {
          await customersRepo.setStores(c.customer_id, [place]);
          if (typeof customersRepo.invalidateCache === 'function') customersRepo.invalidateCache();
          await auditLogRepository.append('customer_store_set', { customer_id: c.customer_id, name: c.name, store: place }, uid);
        } catch (e) { logger.warn(`cd:css set store failed: ${e.message}`); }
      }
      await renderCustomerCard(bot, chatId, messageId, customerName, 'h', uid);
      return;
    }

    if (rest === 'rk' || rest.startsWith('rk:')) {
      if (!config.access.adminIds.includes(uid)) {
        await bot.sendMessage(chatId, 'Customer ranking is admin-only.');
        return;
      }
      const page = rest.startsWith('rk:') ? (parseInt(rest.slice(3), 10) || 0) : 0;
      const backFooter = [[{ text: '👤 Back to customer picker', callback_data: 'cd:pk' }]];
      await sendCustomerRankingReport(bot, chatId, {
        page,
        editMessageId: messageId,
        extraButtons: backFooter,
        pageCallbackPrefix: 'cd:rk',
      });
      return;
    }

    if (rest.startsWith('c:')) {
      const customerName = await cbCustomerName(rest.slice(2));
      await renderCustomerCard(bot, chatId, messageId, customerName, 'h', uid);
      return;
    }

    if (rest.startsWith('t:')) {
      const after = rest.slice(2);
      // tab is single char (h|p|n|a); the colon after it separates the name
      const sepIdx = after.indexOf(':');
      if (sepIdx < 0) return;
      const tab = after.slice(0, sepIdx);
      const customerName = await cbCustomerName(after.slice(sepIdx + 1));
      if (tab === 'a') {
        // Reuse the existing add-note flow; it owns its own prompt + session.
        sessionStore.set(uid, { type: 'add_note_flow', step: 'note_text', customer: customerName });
        await editOrSend(bot, chatId, messageId,
          `✏️ *Add Note for ${customerName}*\n\nType the note (e.g. "prefers Shade 3", "wants bulk discount"):`,
          { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
            [{ text: '⬅ Back to customer', callback_data: `cd:c:${customerName.slice(0, CB_NAME_MAX)}` }],
          ] } });
        return;
      }
      await renderCustomerCard(bot, chatId, messageId, customerName, tab, uid);
      return;
    }

  /* ─── SAMPLE STATUS DATE WINDOW ─── */
  } else if (data.startsWith('smsd:')) {
    const val = data.slice(5);
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: chatId, message_id: messageId }).catch(() => {});
    const opts = val === 'all' ? {} : { daysBack: parseInt(val, 10) };
    await sendSampleStatusReport(bot, chatId, opts);

  /* ─── LIST PACKAGES: DESIGN PICK ─── */
  } else if (data.startsWith('lpk:')) {
    const design = data.slice(4);
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    await bot.answerCallbackQuery(callbackQuery.id);
    if (design === '__more__') {
      await showDesignPickerForReport(bot, chatId, 'lpk', true, messageId);
      return;
    }
    if (design === '__designs__') {
      await showDesignPickerForReport(bot, chatId, 'lpk', false, messageId);
      return;
    }
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: chatId, message_id: messageId }).catch(() => {});
    await maybeSendDesignPreview(bot, chatId, design);
    await sendListPackagesReport(bot, chatId, design);

  /* ─── STOCK VALUE REPORT (Reports hub) ─── */
  } else if (data.startsWith('svr:')) {
    const uid = String(callbackQuery.from.id);
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    if (!pricingService.canSeeSalePrice(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id);

    if (data === 'svr:cancel') {
      sessionStore.clear(uid);
      await bot.editMessageText('❌ Stock Value closed.', {
        chat_id: chatId, message_id: messageId,
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] },
      }).catch(() => {});
      return;
    }

    if (data === 'svr:back') {
      const session = sessionStore.get(uid);
      const page = (session && session.type === 'stock_value') ? (session.page || 0) : 0;
      sessionStore.set(uid, { type: 'stock_value', step: 'list', page, flowMessageId: messageId });
      await renderStockValueList(bot, chatId, uid, page);
      return;
    }

    if (data.startsWith('svr:pg:')) {
      const page = parseInt(data.slice('svr:pg:'.length), 10) || 0;
      const session = sessionStore.get(uid);
      sessionStore.set(uid, {
        type: 'stock_value',
        step: 'list',
        page,
        flowMessageId: messageId || (session && session.flowMessageId) || null,
      });
      await renderStockValueList(bot, chatId, uid, page);
      return;
    }

    if (data.startsWith('svr:dg:')) {
      const design = data.slice('svr:dg:'.length);
      const session = sessionStore.get(uid);
      sessionStore.set(uid, {
        type: 'stock_value',
        step: 'design',
        page: session && session.page != null ? session.page : 0,
        drillDesign: design,
        flowMessageId: messageId,
      });
      await showStockValueDesign(bot, chatId, uid, design);
      return;
    }

  /* ─── CHECK STOCK: DESIGN PICK ─── */
  } else if (data.startsWith('cks:')) {
    const design = data.slice(4);
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    if (design === '__more__') {
      await showDesignPickerForReport(bot, chatId, 'cks', true, messageId);
      return;
    }
    if (design === '__designs__') {
      await showDesignPickerForReport(bot, chatId, 'cks', false, messageId);
      return;
    }
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: chatId, message_id: messageId }).catch(() => {});
    await maybeSendDesignPreview(bot, chatId, design);
    await sendCheckStockReport(bot, chatId, design, uid);

  /* ─── MARK ORDER DELIVERED: ORDER PICK ─── */
  } else if (data.startsWith('mdo:')) {
    const oid = data.slice(4);
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: chatId, message_id: messageId }).catch(() => {});
    await executeMarkOrderDelivered(bot, chatId, uid, oid);

  /* ─── GREETING MENU ACTIVITY TAP ─── */
  } else if (data.startsWith('act:')) {
    let actCode = data.slice(4); // NAV-3 — `let`: an old door button becomes its activity below
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);

    // TRF-9b — any menu navigation sweeps this user's fetched doc views
    // (a delivered dispatch/receipt file must not linger once they move on).
    try { await require('../services/ephemeralDocs').sweep(bot, uid); } catch (_) { /* viewer state only */ }
    // TAG-1 — the Share button of 🏪 Tag a Shop goes as soon as anything else is opened.
    if (actCode !== 'tag_shop') await require('../flows/shopTagFlow').leaveTile(bot, chatId, uid, messageId);

    // NAV-1 — menu navigation ENDS a live flow (its other messages come down;
    // this one becomes the menu, which the janitor would otherwise tombstone),
    // and the hub the user works under is remembered for the "⬅ Back to <Hub>" footer.
    if (actCode === '__back__' || actCode.startsWith('__hub__:')) await sessionJanitor.leaveFlow(bot, uid, messageId);
    // MNU-2 — a tile tapped on the person's own row is menu navigation like a
    // section tap (a live flow ends), then the tile opens as from its section.
    if (actCode.startsWith('__fav__:')) {
      const fav = menuFavourites.tileOf(actCode);
      if (!fav) { await renderGreetingMenuEdit(bot, chatId, messageId, uid, false); return; }
      await sessionJanitor.leaveFlow(bot, uid, messageId);
      navGuard.rememberHub(uid, fav.hub);
      actCode = fav.callback.slice(4);
    }
    if (actCode === '__back__') navGuard.rememberHub(uid, null);
    // Hub tap → expand sub-activities in place (no keyboard wipe).
    if (actCode.startsWith('__hub__:')) {
      const hubId = actCode.slice('__hub__:'.length);
      navGuard.rememberHub(uid, hubId);
      if (await renderHubSubmenu(bot, chatId, messageId, uid, hubId, callbackQuery) !== 'door') return;
      actCode = activityRegistry.doorOf(hubId).code; // NAV-3 — a door (old button too) opens its activity, as the tile does
    }

    // Back tap → restore greeting menu in place.
    if (actCode === '__back__') {
      await renderGreetingMenuEdit(bot, chatId, messageId, uid, false);
      return;
    }
    { const act = activityRegistry.getActivity(actCode); if (act) navGuard.rememberHub(uid, act.hub); } // NAV-1
    // NAV-3 review — a door tile is menu navigation too: end the live flow as the hub tap did (an old `__hub__:` button already has).
    if (!data.startsWith('act:__hub__:')) { const a = activityRegistry.getActivity(actCode); const d = a && activityRegistry.doorOf(a.hub); if (d && d.code === actCode) await sessionJanitor.leaveFlow(bot, uid, messageId); }

    // MNU-1 / audit D-2 — More Options used to fall through to the keyboard
    // wipe below and then fresh-send the expanded grid, so ONE button in the
    // menu behaved under different physics from its six siblings — and it
    // was the one that destroyed your place in the chat (audit L-3), with no
    // way back to the six-item view (L-4). It is navigation like the rest of
    // them, so it now renders through the same path: edit in place while the
    // menu is visible, re-anchor only when it is buried.
    if (actCode === '__more__') {
      await renderGreetingMenuEdit(bot, chatId, messageId, uid, true, callbackQuery);
      return;
    }

    // Any other tap ends the menu lifecycle → wipe the keyboard so the
    // stale message can't be tapped again.
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }).catch(() => {});

    switch (actCode) {
      case 'supply_request': await startSupplyRequestFlow(bot, chatId, uid, messageId); break; // NAV-3 — opens in place of the menu
      case 'upload_receipt': await startReceiptFlow(bot, chatId, uid); break;
      case 'my_orders': {
        const orders = await ordersRepo.getByAssignee(uid);
        if (!orders.length) {
          await editOrSend(bot, chatId, messageId, 'You have no pending supply orders.', {
            reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
          });
          break;
        }
        let out = '📋 *Your Supply Orders*\n\n';
        for (const o of orders) {
          const icon = o.status === 'accepted' ? '✅' : '⏳';
          out += `${icon} *${o.order_id}*\n  Design: ${o.design} | Customer: ${o.customer}\n  Qty: ${o.quantity} | Date: ${o.scheduled_date}\n  Payment: ${o.payment_status} | Status: ${o.status}\n\n`;
        }
        await sendLong(bot, chatId, out, {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
        });
        break;
      }
      case 'mark_delivered':
        await showMarkDeliveredPicker(bot, chatId, uid);
        break;
      case 'give_sample':
        await startSampleFlowButton(bot, chatId, uid, messageId);
        break;
      case 'supply_details': {
        // SDS-1 — the shade-stock drill renders only for admins + Dispatch.
        const sdsRows = (await require('../flows/stockByShadeFlow').canUse(uid))
          ? [[{ text: '🎨 Stock by shade', callback_data: 'sds:start' }]] : [];
        await editOrSend(bot, chatId, messageId, '📊 *Supply Details*\n\nSelect view:', {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [
            [{ text: '📦 Design / Product wise', callback_data: 'sd:design' }],
            [{ text: '👤 Customer wise', callback_data: 'sd:customer' }],
            [{ text: '🏭 Warehouse wise', callback_data: 'sd:warehouse' }],
            ...sdsRows,
            menuNav.backToMenuRow(),
          ] },
        });
        break;
      }
      case 'stock_value':
        if (!pricingService.canSeeSalePrice(uid)) {
          await bot.sendMessage(chatId, 'Stock Value is available to admins only.');
          break;
        }
        await startStockValueFlow(bot, chatId, uid, messageId);
        break;
      case 'my_products': {
        // MKT-1 — warehouse-scoped catalog for marketer/salesman. Salesman
        // also sees today's selling price; marketer sees quantities only.
        const u = await usersRepository.findByUserId(uid);
        // MKT-2 — marketers get the category-first, allocation-scoped view
        // (admin controls which designs + quantities they see). Salesman
        // and everyone else keep the classic warehouse catalog.
        if (fieldRoles.classify(u && u.role) === fieldRoles.MARKETER) {
          await require('../flows/marketerCatalogFlow').start(bot, chatId, uid, messageId);
          break;
        }
        const items = await inventoryRepository.getAll();
        const cat = fieldCatalog.buildCatalog(items, (u && u.warehouses) || [], {
          showPrice: fieldRoles.canSeePrice(u && u.role),
        });
        await sendLong(bot, chatId, cat.text, {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
        });
        break;
      }
      case 'customer_details':
        await showCustomerDetailsPicker(bot, chatId, uid, messageId);
        break;
      // CNET-1b — 📇 Contact Network flow.
      case 'contact_network':
        await require('../flows/contactNetworkFlow').start(bot, chatId, uid, messageId);
        break;
      // MORN-1 — ⏰ Morning Digest settings (admin gate inside the flow).
      case 'morning_digest':
        await require('../flows/morningDigestFlow').start(bot, chatId, uid, messageId);
        break;
      // APX-1 — 🛂 pending approvals, grouped by concern (admin-gated in-flow).
      case 'approvals_inbox':
        await require('../flows/approvalsInboxFlow').start(bot, chatId, uid, messageId);
        break;
      // SNAP-1 — 📸 photo-to-sale.
      case 'snap_sale':
        await require('../flows/snapSaleFlow').start(bot, chatId, uid, messageId);
        break;
      // Legacy entry points — kept so text intents that still hit these
      // callbacks (older keyboards in a user's chat history, etc.) keep
      // working. New menus surface only `customer_details`.
      case 'customer_history':
      case 'customer_pattern':
      case 'customer_notes':
        await showCustomerDetailsPicker(bot, chatId, uid, messageId);
        break;
      case 'add_note':
        await startAddNoteFlow(bot, chatId, uid, messageId);
        break;
      case 'check_stock':
        await showDesignPickerForReport(bot, chatId, 'cks');
        break;
      case 'edit_bale':
        // EDB-1 — flow module; admin-gated inside.
        await require('../flows/editBaleFlow').start(bot, chatId, uid, messageId);
        break;
      case 'list_packages':
        await showDesignPickerForReport(bot, chatId, 'lpk');
        break;
      case 'inventory_details': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await editOrSend(bot, chatId, messageId, '📦 *Inventory Details*\n\nSelect view:', {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [
            [{ text: '🏭 Warehouse wise', callback_data: 'inv:wh' }],
            [{ text: '📦 Design wise', callback_data: 'inv:design' }],
            [{ text: '⬅ Back to menu', callback_data: 'act:__back__' }],
          ] },
        });
        break;
      }
      case 'sales_report': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        { const card = salesReportFlow.periodCard(); await editOrSend(bot, chatId, messageId, card.text, card.opts); } // SRP-1
        break;
      }
      case 'customer_ranking': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await sendCustomerRankingReport(bot, chatId);
        break;
      }
      case 'create_order': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await startOrderFlow(bot, chatId, uid);
        break;
      }
      case 'sample_status': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Sample status report is admin-only.'); break; }
        await showSampleStatusDatePicker(bot, chatId);
        break;
      }
      // PAY-1 — open to everyone: an employee asking for money owed to
      // them is the ordinary case, and every write behind this tile goes
      // through dual-admin approval anyway.
      case 'payments': {
        await require('../flows/paymentFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'payment_received': {
        // PRC-1 — a customer's payment against what they owe (tap door for
        // the retired typed sentence); raises `record_payment` for an admin.
        await require('../flows/paymentReceivedFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'manage_users': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await showUserManagement(bot, chatId, uid);
        break;
      }
      case 'manage_depts': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        const depts = await departmentsRepo.getAll();
        let text = '🏢 *Departments*\n\n';
        for (const d of depts) {
          text += `*${d.dept_name}* (${d.dept_id})\n  Activities: ${d.allowed_activities.join(', ')}\n  Status: ${d.status}\n\n`;
        }
        await sendLong(bot, chatId, text, {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
        });
        break;
      }
      case 'add_user': {
        // USR-C3: in-bot Add Employee flow. Admin-only entry; dual-admin
        // approval enforced at submit via ALWAYS_APPROVAL_ACTIONS.
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        const userAddFlow = require('../flows/userAddFlow');
        await userAddFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'pending_users': {
        // IDR-4 — the queue behind the stranger cards (admin gate in start()).
        const pendingUsersFlow = require('../flows/pendingUsersFlow');
        await pendingUsersFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'mark_attendance': {
        // ATT-C1: employee picks today's location. The flow itself
        // verifies the user is in ATTENDANCE_REQUIRED_USERS and renders
        // a polite gate message if not (so a curious admin tapping the
        // tile during testing gets a sensible screen).
        const attendanceFlow = require('../flows/attendanceFlow');
        await attendanceFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'attendance_admin': {
        // ATT-C2: admin hub for attendance config + today view + mark-on-behalf.
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        const attendanceAdminFlow = require('../flows/attendanceAdminFlow');
        await attendanceAdminFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'attendance_report': {
        // ATT-RPT-1: read-only Reports view (today + 7d/Week/Month + per-employee %).
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        const attendanceReportFlow = require('../flows/attendanceReportFlow');
        await attendanceReportFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'add_warehouse': {
        // WH-C1: first-class entry into the standalone Add-Warehouse flow.
        // Admin-only gate matches the existing `add_warehouse` action's
        // dual-admin approval policy (the requester then still can't
        // self-approve at the queue stage).
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await warehouseFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'remove_warehouse':
        // WH-R1 — ➖ Remove Warehouse / ↩️ Restore (two admins; the flow re-checks ADMIN_IDS and the private chat).
        await require('../flows/warehouseRemoveFlow').start(bot, chatId, uid, messageId);
        break;
      case 'set_design_category': {
        // DCAT-1: design → product-category mapping. Admin-only entry;
        // the action itself sits in ALWAYS_APPROVAL_ACTIONS so a 2nd
        // admin must approve before the label goes live anywhere.
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await require('../flows/designCategoryFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'allocate_marketer': {
        // MKT-2: admin controls which designs (and how many bales) each
        // marketer sees in My Products. Direct admin write — no approval
        // queue — so allocation changes are instant during field testing.
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await require('../flows/allocateMarketerFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'finalize_landed_cost': {
        // LANDED-COST C1 — admin finalises USD cost / yard + container
        // charges for a GRN. Dual-admin gated at submit time (action in
        // ALWAYS_APPROVAL_ACTIONS); admin-only entry gate prevents
        // employees from even reaching the flow.
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        const landedCostFlow = require('../flows/landedCostFlow');
        await landedCostFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'daily_branch_ops': {
        // BR-OPS C1 — branch manager's daily routine (camera check +
        // opening cash). No admin gate; per-user visibility is enforced
        // by the Departments.allowed_activities CSV at menu-render time.
        // The flow itself is idempotent — re-tapping after open just
        // shows the status panel.
        const dailyBranchOpsFlow = require('../flows/dailyBranchOpsFlow');
        await dailyBranchOpsFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'sell_bale': {
        // ST-1 — fully tappable sale (container → bales → customer →
        // salesperson → bank → date), typo-free by construction. Hands off
        // to the proven sale pipeline (bill photo → approval → enrichment).
        const sellBaleFlow = require('../flows/sellBaleFlow');
        await sellBaleFlow.start(bot, chatId, uid);
        break;
      }
      case 'bundle_sale': {
        // BUNDLE-SALE C1 — Kano poly-colour design-first picker.
        // Reuses the dual-admin sale_bundle gate at submit, so any
        // employee with sell permission can launch it; the approval
        // queue still enforces 2nd-admin review.
        const bundleSaleFlow = require('../flows/bundleSaleFlow');
        await bundleSaleFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'web_dashboard': {
        // ANA-1a — mint a single-use magic link (Telegram is the identity
        // provider). Admins see everything; managers get their departments'
        // numbers + their warehouses' audits, enforced server-side.
        const usersRepository = require('../repositories/usersRepository');
        const u = await usersRepository.findByUserId(uid).catch(() => null);
        const isAdm = config.access.adminIds.includes(uid) || auth.isAdmin(uid);
        const isMgr = !!u && String(u.role || '').toLowerCase() === 'manager';
        if (!isAdm && !isMgr) {
          await bot.sendMessage(chatId, '📊 The web dashboard is for admins and managers.');
          break;
        }
        if (!config.baseUrl) {
          await bot.sendMessage(chatId, '📊 BASE_URL is not configured on the server — set it in Railway variables first.');
          break;
        }
        const webSessionService = require('../services/webSessionService');
        // GNT-2 — the reporting selection. Each button carries its OWN
        // single-use token (a magic link redeems once, so one token cannot
        // feed three buttons) and lands on its page via the /auth `to`
        // whitelist. Once inside, the pages cross-link through the nav
        // strip on the 12h session cookie.
        const identity = {
          userId: uid,
          name: (u && u.name) || uid,
          role: isAdm ? 'admin' : 'manager',
          departments: (u && u.departments) || [],
          warehouses: (u && u.warehouses) || [],
        };
        const linkTo = (page) => `${config.baseUrl}/auth?t=${webSessionService.mintLoginToken(identity)}&to=${encodeURIComponent(page)}`;
        const cardText = `📊 *Your dashboard login*\n\nPick a report. Each link works ONCE and expires in 5 minutes — once you're in, the top bar switches between all of them for 12 hours. Don't forward these.`;
        // LNK-1 (owner, 27-Aug-2026) — login_url buttons open the browser
        // DIRECTLY: no "Open Link?" popup, just Telegram's one-time per-user
        // login consent, then instant forever. Telegram only accepts them
        // when the bot's domain is registered (@BotFather → /setdomain →
        // the BASE_URL host); until then the send is rejected with
        // BOT_DOMAIN_INVALID and we fall back to plain url buttons — same
        // links, popup and all. Each attempt mints FRESH single-use tokens,
        // so a rejected send never burns the ones that were delivered.
        const cardOpts = (direct) => ({
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [
            ['📊 Overview', '/ops'], ['🧮 Allocation Matrix', '/allocations'], ['📅 Employee Work Plan', '/gantt'],
          ].map(([label, page]) => [direct
            ? { text: label, login_url: { url: linkTo(page) } }
            : { text: label, url: linkTo(page) }]) },
        });
        try {
          await bot.sendMessage(chatId, cardText, cardOpts(true));
        } catch (e) {
          if (/BOT_DOMAIN_INVALID|LOGIN_URL/i.test(e.message || '')) {
            logger.warn('web_dashboard: login_url rejected — register the domain via @BotFather /setdomain; falling back to url buttons');
            await bot.sendMessage(chatId, cardText, cardOpts(false));
          } else { throw e; }
        }
        break;
      }
      case 'reminder_controls': {
        // APR-2 — ⏰ per-department reminder toggles behind approval.
        const reminderConfigFlow = require('../flows/reminderConfigFlow');
        await reminderConfigFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'sales_browser': {
        // RPT-2 — 📈 date-wise tappable sales/supplies browser (admin-only).
        const salesBrowserFlow = require('../flows/salesBrowserFlow');
        await salesBrowserFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'warehouse_audit': {
        // WAU-3 (owner 20-Jul): warehouse staff run BLIND-count audits —
        // the flow never shows them book quantities, so the old admin-only
        // gate is lifted; only 🔬 Deep inspect stays admin-gated inside.
        const warehouseAuditFlow = require('../flows/warehouseAuditFlow');
        await warehouseAuditFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'data_health': {
        // SEN-1 — read-only cross-sheet consistency checks (admin-only,
        // gated in the flow's start()).
        const dataHealthFlow = require('../flows/dataHealthFlow');
        await dataHealthFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'agent_access': {
        // AGT-1 — the coding agent's read-only data door (admin-only, gated
        // in the flow's start()).
        await require('../flows/agentAccessFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'my_requests': {
        // REQ-1 — the person's own requests; an admin may widen the scope.
        await require('../flows/myRequestsFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'backup': {
        // BKP-2 — the offsite backup's status card (admin-only, gated in
        // the flow's start()).
        await require('../flows/backupFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'display_units': {
        // TV-2 — bales ⇄ thans display-unit switch. Admin/manager request
        // gate lives inside the flow; the change itself only applies after
        // admin approval (set_unit_display, ALWAYS_APPROVAL_ACTIONS).
        const unitDisplayFlow = require('../flows/unitDisplayFlow');
        await unitDisplayFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'transfer_stock': {
        // TRF-2 — staged warehouse transfer wizard (TRF-8: any-active-user
        // gate lives inside the flow; dispatcher/receiver chain is the control).
        const transferFlow = require('../flows/transferFlow');
        await transferFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'transfers_view': {
        // TRF-2 — read-only open-transfers list.
        const transferFlow = require('../flows/transferFlow');
        await transferFlow.showList(bot, chatId, uid, messageId);
        break;
      }
      case 'sold_bales_lookup': {
        // SBL-1 — read-only sold-bale drill-down (customer → date → bale
        // detail). Visibility is via the Reporting hub; sale price/value
        // inside the flow is gated by pricingService.canSeeSalePrice, so
        // no admin gate here (non-price roles see quantities only).
        const soldBalesFlow = require('../flows/soldBalesFlow');
        await soldBalesFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'store_sales': {
        // SFS-1 — sales by place (warehouse/store → sale days → the day's
        // card). Read-only; admin-only, gated in the flow's start().
        await require('../flows/storeSalesFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'sales_access': {
        // SSA-1 — tick, per employee, the places whose sales they may see.
        // Admin-only, gated in the flow's start().
        await require('../flows/salesAccessFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'office_expense': {
        // BR-OPS C1 — batch entry of office expenses. Single-admin
        // sign-off (record_office_expense ∈ WRITE_ACTIONS). Same
        // department-driven visibility model as daily_branch_ops.
        const officeExpenseFlow = require('../flows/officeExpenseFlow');
        await officeExpenseFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'manage_wh': {
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        // WH-C1: read the MERGED list (Inventory-derived ∪ WAREHOUSE_LIST)
        // so a warehouse the admin just added but hasn't yet received
        // into is still visible here. The old version read only
        // inventoryRepository.getWarehouses() and silently dropped names
        // that existed only in the settings CSV.
        const { raw: whs } = await warehouseFlow.listMergedWarehouses();
        // WH-R1 — removed names listed apart (lenient: a failed read shows them with the others); every name escaped.
        const whReg = require('../services/warehouseRegistry');
        const removedWh = await whReg.entries('lenient');
        const activeWh = whReg.pickableIn(new Set(removedWh.map((r) => r.key)), whs);
        const mdWh = whReg.mdName;
        let text = '🏭 *Warehouses*\n\n';
        if (activeWh.length === 0 && removedWh.length) {
          text += '_No active warehouse._'; // WH-R1 — stores exist, every one removed
        } else if (activeWh.length === 0) {
          text += '_No warehouses registered yet._\nTap below to add one.\n';
        } else {
          for (const w of activeWh) text += `• ${mdWh(w)}\n`;
          text += '\nTo assign a warehouse to a user, use 👥 Manage Users.';
        }
        if (removedWh.length) text += `\n\n➖ Removed (${removedWh.length}): ${removedWh.map((r) => mdWh(r.name)).join(' · ')}\n_Hidden where goods arrive or a store is assigned. Their sales stay in every report._`;
        // WH-R1 — the door's button: this screen is for admins of the Railway list only (first line of the case), and the door re-checks.
        const rows = [
          [{ text: '➕ Add Warehouse', callback_data: 'act:add_warehouse' }, { text: '➖ Remove Warehouse', callback_data: 'act:remove_warehouse' }],
          menuNav.backToMenuRow(),
        ];
        await editOrSend(bot, chatId, messageId, text, {
          parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: rows },
        });
        break;
      }
      case 'manage_banks':
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await showBankManager(bot, chatId, uid, messageId);
        break;
      case 'update_price':
        if (!config.access.adminIds.includes(uid)) { await bot.sendMessage(chatId, 'Admin only.'); break; }
        await startUpdatePriceFlow(bot, chatId, uid, messageId);
        break;
      case 'return_than':
        // RET-4 — the tile now opens the customer-first multi-than return
        // card (returnFlow, `rn:`). The legacy tap picker and its rt*
        // handlers stay in place, dead, until the removal ticket.
        await require('../flows/returnFlow').start(bot, chatId, uid, messageId);
        break;
      case 'supply_ledger': {
        // SLG-1 — owner's goods-only per-customer ledger.
        const supplyLedgerFlow = require('../flows/supplyLedgerFlow');
        await supplyLedgerFlow.start(bot, chatId, uid, messageId);
        break;
      }
      case 'supply_statement': {
        // SLED-1 — quantities-only supply statement PDF (admin gate in flow).
        await require('../flows/supplyStatementFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'add_customer': {
        // CUS-1 — the SINGLE creation door, freezable from Settings during
        // the owner's typo cleanup (CUSTOMER_CREATION_ENABLED=0, no deploy).
        const cusSettings = await settingsRepo.getAll().catch(() => ({}));
        if (Number(cusSettings.CUSTOMER_CREATION_ENABLED ?? 1) !== 1) {
          await bot.sendMessage(chatId,
            '🔒 Customer creation is temporarily frozen (list cleanup in progress). Existing customers are all searchable.');
          break;
        }
        await startAddCustomerFlow(bot, chatId, uid, messageId);
        break;
      }
      case 'add_prospect': {
        // PRS-1 — the short path into the same door; the same freeze applies.
        const prsSettings = await settingsRepo.getAll().catch(() => ({}));
        if (Number(prsSettings.CUSTOMER_CREATION_ENABLED ?? 1) !== 1) {
          await bot.sendMessage(chatId,
            '🔒 Adding customers is paused for now (list cleanup in progress). Nothing was opened.');
          break;
        }
        await startAddProspect(bot, chatId, uid, messageId);
        break;
      }
      case 'business_glance': {
        // GLA-1 — admin pulse card (flow gates admin itself).
        await require('../flows/businessGlanceFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'merge_customers': {
        // CUS-1 Phase E — admin typo-cleanup tool (flow gates admin itself).
        await require('../flows/customerMergeFlow').start(bot, chatId, uid, messageId);
        break;
      }
      case 'upload_design_photo':
        await startDesignAssetUploadFlow(bot, chatId, uid);
        break;
      case 'photo_work':
        // PWK-1 — 📷 Photo Work: the admins' list and assignments, or the employee's own card.
        await require('../flows/photoWorkFlow').start(bot, chatId, uid, messageId);
        break;
      case 'drive_photos':
        // DRV-1 — 📥 Photos from Drive (admins; the flow re-checks).
        await require('../flows/drivePhotosFlow').start(bot, chatId, uid, messageId);
        break;
      case 'tag_shop':
        // TAG-1 — 🏪 Tag a Shop: every employee; the flow checks the person itself.
        await require('../flows/shopTagFlow').start(bot, chatId, uid, messageId);
        break;
      case 'manage_design_photos':
        await startManageDesignPhotos(bot, chatId, uid, messageId);
        break;
      case 'shade_photos':
        // SHP-1 — per-shade garment photos (flow module; same approval as pages).
        await require('../flows/shadePhotoFlow').start(bot, chatId, uid, messageId);
        break;
      case 'browse_catalog':
        await startBrowseCatalog(bot, chatId, uid, messageId);
        break;
      case 'search_design_photo':
        await startSearchDesignPhoto(bot, chatId, uid, messageId);
        break;
      case 'catalog_stats':
        await showCatalogStats(bot, chatId, uid, messageId);
        break;
      case 'supply_catalog':
        await catalogFlows.startSupplyCatalogFlow(bot, chatId, uid, messageId);
        break;
      case 'loan_catalog':
        await catalogFlows.startLoanCatalogFlow(bot, chatId, uid, messageId);
        break;
      case 'return_catalog':
        await catalogFlows.startReturnCatalogFlow(bot, chatId, uid, messageId);
        break;
      case 'register_marketer':
        await catalogFlows.startRegisterMarketerFlow(bot, chatId, uid, messageId);
        break;
      case 'catalog_tracker':
        await catalogFlows.startCatalogTracker(bot, chatId, uid, messageId);
        break;
      // CAT-E1 — 📥 Catalogue Entry (typed lines or a sheet → one admin approves).
      case 'catalog_entry':
        await require('../flows/catalogueEntryFlow').start(bot, chatId, uid, messageId);
        break;
      case 'manage_catalog_stock':
        await catalogFlows.startManageCatalogStock(bot, chatId, uid, messageId);
        break;
      // Task hub entries — delegate to taskFlow module.
      case 'assign_task':
        await taskFlow.startAssign(bot, chatId, uid, messageId);
        break;
      case 'snap_task': // PTK-1
        await require('../flows/snapTaskFlow').start(bot, chatId, uid, messageId);
        break;
      case 'my_tasks':
        await taskFlow.showMyTasks(bot, chatId, uid, messageId);
        break;
      case 'team_tasks':
        await taskFlow.showTeamTasks(bot, chatId, uid, messageId);
        break;
      case 'pending_signoff':
        await taskFlow.showPendingSignOff(bot, chatId, uid, messageId);
        break;
      case 'payouts':
        await taskFlow.showPayouts(bot, chatId, uid, messageId);
        break;
      case 'notifications':
        // T2 — per-admin opt-in/out toggles for the Admin Activity Feed.
        if (!config.access.adminIds.includes(uid)) {
          await bot.sendMessage(chatId, 'Notifications settings are admin-only.');
          break;
        }
        await notificationsFlow.renderToggleScreen(bot, chatId, uid, messageId);
        break;
      case 'sales_workflow':
        // T3 — admin read-only lens on the supply-order pipeline.
        if (!config.access.adminIds.includes(uid)) {
          await bot.sendMessage(chatId, 'Sales Workflow is admin-only.');
          break;
        }
        await salesWorkflowView.showSalesWorkflow(bot, chatId, uid, messageId);
        break;
      case 'receive_goods':
        // P2 — GRN flow. Admins execute directly; employees route through
        // admin approval (see WRITE_ACTIONS in risk/evaluate.js).
        await goodsReceiptFlow.start(bot, chatId, uid, messageId);
        break;
      case 'bulk_receive_goods':
        // TCSI-2: tile now opens a Strict/Lenient sub-menu so both modes
        // share one umbrella tile ("Add Stock (CSV)"). Each branch reuses
        // its own flow's start() — neither flow is modified here.
        await bot.sendMessage(chatId,
          '📦 *Add Stock (CSV) — choose mode*\n\n' +
          '🛡️ *Strict* — block if same bale # or design # already exists in the chosen warehouse. ' +
          'Recommended for normal restock.\n\n' +
          '🔄 *Lenient* — batch-aware (P2.5 original). Same bale # is welcomed as a new physical bale ' +
          'with its own `bale_uid`. Use when re-baling or re-importing legitimately.\n\n' +
          '_Both modes share the same dual-admin approval, file-hash idempotency, and audit trail._',
          {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: [
              [{ text: '🛡️ Strict (recommended)',     callback_data: 'bulkrcv:mode:strict' }],
              [{ text: '🔄 Lenient (batch-aware)',    callback_data: 'bulkrcv:mode:lenient' }],
              [{ text: '⬅️ Back',                     callback_data: 'bulkrcv:mode:back' }],
            ] },
          });
        break;
      case 'photo_receive_goods':
        // P5 — Photo Receive (image/PDF + OCR). Same dual-admin gate as
        // bulk_receive_goods; OCR is purely a capture mechanism, the
        // approval + persistence path is shared.
        await photoReceiveFlow.start(bot, chatId, uid, messageId);
        break;
      case 'procurement_plan':
        // P4 — admin Procurement Plan view (low-stock + open POs + new PO).
        if (!config.access.adminIds.includes(uid)) {
          await bot.sendMessage(chatId, 'Procurement Plan is admin-only.');
          break;
        }
        await procurementPlanView.showPlan(bot, chatId, uid, messageId);
        break;
      default:
        await bot.sendMessage(chatId, 'Feature coming soon.');
    }

  /* ─── SUPPLY REQUEST FLOW: CONTAINER (arrival batch) ─── */
  } else if (data.startsWith('srf_ct:')) {
    const batch = data.slice('srf_ct:'.length);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    let session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') {
      // Session expired mid-flow — rebuild a minimal one so the pick still works.
      // Rebuild with the user's REAL scope — an empty array means "no
      // filter" downstream, which handed a rebuilt session every warehouse.
      session = {
        type: 'supply_req_flow', cart: [],
        _scopeWarehouses: await supplyScopeWarehouses(uid),
        flowMessageId: callbackQuery.message.message_id,
      };
    }
    // SRF-5 — the container is a FILTER on the design screen (`*` = all).
    // A tap from a card sent before SRF-5 (no store yet) lands on the store
    // step instead. A category that has no stock under the new container
    // is dropped rather than shown empty.
    session.arrivalBatch = batch === '*' ? '' : batch;
    delete session.categoryStepShown;
    delete session.designPage;
    session.flowMessageId = session.flowMessageId || callbackQuery.message.message_id;
    if (session.warehouse && session.category) {
      const cats = await getSupplyCategories(session.arrivalBatch, [session.warehouse]);
      if (!cats.some((c) => c.category === session.category)) delete session.category;
    }
    session.step = session.warehouse ? 'design' : 'warehouse';
    sessionStore.set(uid, session);
    if (session.warehouse) await showDesignsForWarehouse(bot, chatId, uid, session.warehouse);
    else await proceedAfterContainer(bot, chatId, uid);

  /* ─── SUPPLY REQUEST FLOW: CATEGORY FILTER (SRF-CAT → SRF-5 chip) ─── */
  } else if (data.startsWith('srf_cg:')) {
    const cat = data.slice('srf_cg:'.length);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') {
      await bot.sendMessage(chatId, '⚠️ Session expired. Open 📦 Supply Request again.');
      return;
    }
    if (cat === '*') delete session.category; else session.category = cat;
    delete session.categoryStepShown;
    delete session.designPage;
    session.step = session.warehouse ? 'design' : 'warehouse';
    sessionStore.set(uid, session);
    if (session.warehouse) await showDesignsForWarehouse(bot, chatId, uid, session.warehouse);
    else await proceedAfterContainer(bot, chatId, uid);

  /* ─── SUPPLY REQUEST FLOW: FILTER CHIPS (SRF-5) ─── */
  } else if (data.startsWith('srf_fc:')) {
    const kind = data.slice('srf_fc:'.length) === 'cg' ? 'cg' : 'ct';
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow' || !session.warehouse) {
      await bot.sendMessage(chatId, '⚠️ Session expired. Open 📦 Supply Request again.');
      return;
    }
    session.flowMessageId = session.flowMessageId || callbackQuery.message.message_id;
    sessionStore.set(uid, session);
    await showSupplyFilterPicker(bot, chatId, uid, kind);

  /* ─── SUPPLY REQUEST FLOW: WAREHOUSE ─── */
  } else if (data.startsWith('srf_wh:')) {
    const warehouse = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    // Preserve the container choice (+ scope) made on the prior step; only
    // stamp the warehouse and advance. multiWarehouse stays true since the
    // user reached here from a warehouse list (design picker offers "Back
    // to warehouses").
    const session = sessionStore.get(uid) || { type: 'supply_req_flow', cart: [], arrivalBatch: '' };
    session.type = 'supply_req_flow';
    // SEC — this callback can arrive with ANY warehouse name (Telegram
    // clients send arbitrary callback_data) and used to rebuild a session
    // from nothing, so a replay exposed other warehouses' stock, opening
    // balances and in-transit pipeline. Validate against the user's scope.
    if (!session._scopeWarehouses || !session._scopeWarehouses.length) {
      session._scopeWarehouses = await supplyScopeWarehouses(uid);
    }
    const scope = session._scopeWarehouses || [];
    const inScope = !scope.length
      || scope.some((w) => String(w).trim().toLowerCase() === String(warehouse).trim().toLowerCase());
    if (!inScope) {
      await bot.sendMessage(chatId, '⚠️ That warehouse is not in your supply scope.');
      return;
    }
    session.warehouse = warehouse;
    session.cart = session.cart || [];
    session.step = 'design';
    session.multiWarehouse = true;
    session.flowMessageId = session.flowMessageId || callbackQuery.message.message_id;
    sessionStore.set(uid, session);
    await showDesignsForWarehouse(bot, chatId, uid, warehouse, session.flowMessageId);

  /* ─── SUPPLY REQUEST FLOW: DESIGN PAGE NAV ─── */
  } else if (data.startsWith('srf_dgpg:')) {
    const dir = data.slice(9);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    const session = sessionStore.get(uid);
    if (session && session.type === 'supply_req_flow') {
      session.designPage = (session.designPage || 0) + (dir === 'next' ? 1 : -1);
      if (session.designPage < 0) session.designPage = 0;
      sessionStore.set(uid, session);
      await showDesignsForWarehouse(bot, chatId, uid, session.warehouse);
    }

  /* ─── SUPPLY REQUEST FLOW: IN-TRANSIT CARD (TV-6) ─── */
  } else if (data.startsWith('srf_tl:')) {
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') {
      await bot.sendMessage(chatId, '⚠️ Session expired. Open 📦 Supply Request again.');
      return;
    }
    await showTransitList(bot, chatId, uid, session.warehouse);

  /* ─── SUPPLY REQUEST FLOW: BACK NAVIGATION ─── */
  // One callback prefix `srf_back:<target>` covers every step. Each
  // branch resets the session step back, clears any partial selection
  // captured beyond that point, and re-renders the target picker via
  // editOrSendAnchored (which edits the current flow message in place).
  } else if (data.startsWith('srf_back:')) {
    const target = data.slice('srf_back:'.length);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;

    if (target === 'design') {
      session.step = 'design';
      delete session.currentDesign;
      delete session.lastAddedDesign; // SRF-ADD — the user left the design
      delete session.currentShade;
      delete session.currentShadeName;
      delete session.currentAvailPkgs;
      sessionStore.set(uid, session);
      // The current preview photo (if any) is for the design we're
      // navigating away from — drop it so the design picker isn't
      // sitting under a stale photo.
      await clearDesignPreview(bot, chatId, uid);
      await showDesignsForWarehouse(bot, chatId, uid, session.warehouse);
    } else if (target === 'shade') {
      session.step = 'shade';
      delete session.currentShade;
      delete session.currentShadeName;
      delete session.currentAvailPkgs;
      // The currently-live message is the text quantity picker
      // (flowMessageId). Deleting it lets the new shade picker — which
      // is a fresh photo+buttons combo when a catalog asset exists —
      // take its place without leaving the quantity message stranded.
      if (session.flowMessageId) {
        await bot.deleteMessage(chatId, session.flowMessageId).catch(() => {});
        session.flowMessageId = null;
      }
      sessionStore.set(uid, session);
      await showShadesForDesign(bot, chatId, uid, session.currentDesign, session.warehouse);
    } else if (target === 'cart') {
      session.step = 'cart';
      // SRF-ADD — reachable from the shade picker now: its photo combo (or
      // album) must not stay live above the cart card. A no-op from every
      // other step (nothing is tracked there).
      await clearDesignPreview(bot, chatId, uid);
      delete session.customer;
      delete session.salesperson;
      delete session.paymentMode;
      delete session.supplyDate;
      sessionStore.set(uid, session);
      await showCartSummary(bot, chatId, uid);
    } else if (target === 'customer') {
      session.step = 'customer';
      delete session.salesperson;
      delete session.paymentMode;
      delete session.supplyDate;
      sessionStore.set(uid, session);
      await showSupplyCustomerPicker(bot, chatId, uid);
    } else if (target === 'salesperson') {
      session.step = 'salesperson';
      delete session.supplier;
      delete session.paymentMode;
      delete session.supplyDate;
      sessionStore.set(uid, session);
      await showSupplySalespersonPicker(bot, chatId, uid, false);
    } else if (target === 'supplier') {
      session.step = 'supplier';
      delete session.paymentMode;
      delete session.supplyDate;
      sessionStore.set(uid, session);
      await showSupplySupplierPicker(bot, chatId, uid, false);
    } else if (target === 'payment') {
      session.step = 'payment';
      delete session.supplyDate;
      sessionStore.set(uid, session);
      await showSupplyPaymentPicker(bot, chatId, uid);
    } else if (target === 'date') {
      session.step = 'date';
      session.awaitingDocument = false;
      delete session.docFileId;
      sessionStore.set(uid, session);
      await showSupplyDatePicker(bot, chatId, uid);
    } else if (target === 'warehouse') {
      // Back to the warehouse list for the CURRENT container (preserve the
      // arrival-batch pick). Only offered on the design picker while the
      // cart is empty, so resetting the warehouse step is safe.
      await clearDesignPreview(bot, chatId, uid);
      session.step = 'warehouse';
      delete session.warehouse;
      delete session.currentDesign;
      delete session.designPage;
      sessionStore.set(uid, session);
      await proceedAfterContainer(bot, chatId, uid);
    } else if (target === 'category' || target === 'container') {
      // SRF-5 — the category and container STEPS are gone (they are filter
      // chips on the design screen); a Back aimed at either from a card
      // sent before SRF-5 lands on the store step with the filters as set.
      await clearDesignPreview(bot, chatId, uid);
      session.step = 'warehouse';
      delete session.categoryStepShown;
      delete session.warehouse;
      delete session.multiWarehouse;
      delete session.currentDesign;
      delete session.designPage;
      sessionStore.set(uid, session);
      await proceedAfterContainer(bot, chatId, uid);
    } else if (target === 'quantity') {
      session.step = 'quantity';
      sessionStore.set(uid, session);
      const lbl = await productTypesRepo.getLabels(session.productType || 'fabric');
      await showQuantityPicker(bot, chatId, uid, session.currentDesign, session.currentShade, session.warehouse, session.currentAvailPkgs, lbl);
    } else if (target === 'document') {
      await showSupplyConfirmation(bot, chatId, uid);
    }

  /* ─── SUPPLY REQUEST FLOW: DESIGN ─── */
  } else if (data.startsWith('srf_dg:')) {
    const design = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    // Delete the design picker outright (instead of just wiping its
    // keyboard) so the chat doesn't carry a stale "Select design: …"
    // tombstone above the photo. If the user taps "Back to designs"
    // later we'll send a brand-new picker.
    const session = sessionStore.get(uid);
    if (session) {
      await bot.deleteMessage(chatId, callbackQuery.message.message_id).catch(() => {});
      if (session.flowMessageId === callbackQuery.message.message_id) {
        session.flowMessageId = null;
        sessionStore.set(uid, session);
      }
    }
    const wh = session ? session.warehouse : '';
    // showShadesForDesign now sends photo+shade buttons as ONE combo
    // message (when a catalog asset exists), so we no longer pre-send
    // a separate preview photo here.
    await showShadesForDesign(bot, chatId, uid, design, wh);

  /* ─── SUPPLY REQUEST FLOW: SHADE ─── */
  } else if (data.startsWith('srf_all:')) {
    /* ─── SUPPLY REQUEST FLOW: TAKE ALL SHADES OF A DESIGN ─── */
    const design = data.slice('srf_all:'.length);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired. Start again.' });
      return;
    }
    // Recompute availability against the live cart so we never over-add a
    // shade the user already put some of into the cart.
    const adjusted = await getAdjustedAvailability(session.warehouse, session.cart || [], session.arrivalBatch, session.category);
    const designShades = adjusted.filter((a) => a.design === design);
    let nameMap;
    try {
      const asset = await designAssetsRepo.findActive(design);
      nameMap = buildShadeNameMap(asset);
    } catch (_) {
      nameMap = new Map();
    }
    const lines = buildSelectAllLines(designShades, nameMap);
    if (!lines.length) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Nothing left to add for this design.' });
      return;
    }
    for (const line of lines) {
      session.currentShadeName = line.shadeName;
      addToCart(session, line.design, line.shade, line.quantity);
    }
    session.currentShadeName = '';
    sessionStore.set(uid, session);
    const totalAdded = lines.reduce((sum, l) => sum + l.quantity, 0);
    await bot.answerCallbackQuery(callbackQuery.id, {
      text: `Added all ${lines.length} shades (${totalAdded}) of ${design}.`,
    });
    // The shade picker may be a photo+buttons combo; drop it like srf_sh does
    // so the cart summary is the only live message.
    await clearDesignPreview(bot, chatId, uid);
    await showCartSummary(bot, chatId, uid);

  } else if (data.startsWith('srf_sh:')) {
    const parts = data.slice(7).split('|');
    const design = parts[0];
    const shade = parts[1];
    const availPkgs = parseInt(parts[2]) || 0;
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;
    session.currentDesign = design;
    session.currentShade = shade;
    session.currentAvailPkgs = availPkgs;
    // Resolve the shade name from the catalog so the quantity picker
    // (and every step after — cart, customer, …, admin notification)
    // can show "Shade: 3 - Beige" instead of just "Shade: 3". The photo
    // bubble is about to be deleted, so this is what carries the color
    // forward visually.
    try {
      const asset = await designAssetsRepo.findActive(design);
      const nameMap = buildShadeNameMap(asset);
      session.currentShadeName = nameMap.get(String(shade)) || '';
    } catch (_) {
      session.currentShadeName = '';
    }
    session.step = 'quantity';
    sessionStore.set(uid, session);
    // SHP-1 — the photo combo is no longer dropped here: showQuantityPicker
    // morphs it in place into the shade's garment photo (or just its caption)
    // and only clears it when no in-place edit is possible.
    await showQuantityPicker(bot, chatId, uid, design, shade, session.warehouse, availPkgs);

  } else if (data === 'srf_shpfull') {
    // SHP-1 — the shade's stored bytes as a DOCUMENT (Telegram recompresses
    // photos; it never touches a document).
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow' || !session.currentDesign) return;
    await require('../services/shadePhotoPresenter').sendFullQuality(bot, chatId, {
      design: session.currentDesign, shadeNo: session.currentShade,
      shadeName: session.currentShadeName, arrivalBatch: session.arrivalBatch,
    });

  /* ─── SUPPLY REQUEST FLOW: QUANTITY SELECTION ─── */
  } else if (data.startsWith('srf_qty:')) {
    const val = data.slice(8);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired. Start again.' });
      return;
    }

    if (val === '__custom__') {
      await bot.answerCallbackQuery(callbackQuery.id);
      await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
      session.step = 'custom_quantity';
      sessionStore.set(uid, session);
      const lbl = await productTypesRepo.getLabels(session.productType || 'fabric');
      const cPlural = productTypesRepo.pluralize(lbl.container_label, 2).toLowerCase();
      // CART-PEEK — the fourth place a quantity is chosen keeps the basket
      // in view too (plain text: the block carries no Markdown).
      const prompt = await bot.sendMessage(chatId, `Type the number of ${cPlural} (max ${session.currentAvailPkgs}):${cartPeek(session, { markdown: false })}`, {
        reply_markup: { inline_keyboard: [[
          { text: '⬅️ Back', callback_data: 'srf_back:quantity' },
          { text: '❌ Cancel', callback_data: 'srf_cart:cancel' },
        ]] },
      });
      if (prompt && prompt.message_id) trackAux(uid, prompt.message_id); // SJ-4
      return;
    }

    const qty = parseInt(val);
    if (isNaN(qty) || qty < 1 || qty > session.currentAvailPkgs) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: `Invalid. Choose 1 – ${session.currentAvailPkgs}.` });
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id, { text: `${qty} added: ${session.currentDesign} ${formatShadeRef(session.currentShade, session.currentShadeName)}` });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    addToCart(session, session.currentDesign, session.currentShade, qty);
    sessionStore.set(uid, session);
    await detachShadePhotoAfterQuantity(bot, chatId, uid, qty); // SHP-1
    await showCartSummary(bot, chatId, uid);

  /* ─── SUPPLY REQUEST FLOW: CART ACTIONS ─── */
  } else if (data.startsWith('srf_cart:')) {
    const action = data.slice(9);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;

    if (action === 'add') {
      // SRF-ADD — back to the shade picker of the design just added when it
      // still has shades to offer (see addMoreDesign); else the design list.
      const again = await addMoreDesign(session);
      if (again) {
        // SHP-2b — the shade picker used to reach clearDesignPreview on this
        // path (previewMessageId was null, so keepForMorph was false), and
        // that call is what swept the SJ-4 tracked prompts. Re-attaching the
        // record below makes keepForMorph true, so the sweep has to happen
        // here or a live "Type the number of bales" prompt — which the typed
        // path never wipes — survives under the reused bubble with working
        // ⬅️ Back / ❌ Cancel buttons.
        await disposeAux(bot, chatId, uid);
        session.step = 'shade';
        delete session.currentShade;
        delete session.currentShadeName;
        delete session.currentAvailPkgs;
        // SHP-2 — the picture of the line just added IS this design's
        // bubble: hand it back to the shade picker as the live preview so
        // showShadesForDesign's keepForMorph path morphs it into the
        // swatch page in place. Without this the picker sends a second
        // photo and the record is stranded above it — one orphan per
        // added line (owner's screenshot, 11-Sep-2026).
        if (session.recordPhotoId && session.recordDesign === again) {
          session.previewMessageId = session.recordPhotoId;
          session.previewIsPhoto = true;
          session.currentDesign = again;
          delete session.recordPhotoId;
          delete session.recordDesign;
          delete session.recordShade;
        }
        // The cart card is the live flow message and the shade picker is a
        // fresh photo combo when a catalog asset exists — delete the card
        // rather than strand it, exactly as srf_back:shade does with the
        // quantity card.
        if (session.flowMessageId) {
          await bot.deleteMessage(chatId, session.flowMessageId).catch(() => {});
          session.flowMessageId = null;
        }
        sessionStore.set(uid, session);
        await showShadesForDesign(bot, chatId, uid, again, session.warehouse);
      } else {
        await showDesignsForWarehouse(bot, chatId, uid, session.warehouse);
      }
    } else if (action === 'remove') {
      if (!session.cart || !session.cart.length) {
        const nag = await bot.sendMessage(chatId, '🛒 Cart is empty.');
        if (nag && nag.message_id) trackAux(uid, nag.message_id); // SJ-4
        return;
      }
      const rows = session.cart.map((c, i) => [{
        text: `🗑️ ${c.design} ${formatShadeRef(c.shade, c.shadeName)} × ${c.quantity}`,
        callback_data: `srf_rm:${i}`,
      }]);
      rows.push([{ text: '⬅️ Back', callback_data: 'srf_cart:back' }]);
      const picker = await bot.sendMessage(chatId, 'Tap an item to remove:', { reply_markup: { inline_keyboard: rows } });
      if (picker && picker.message_id) trackAux(uid, picker.message_id); // SJ-4
    } else if (action === 'proceed') {
      if (!session.cart || !session.cart.length) {
        const nag = await bot.sendMessage(chatId, '⚠️ Add at least one item to proceed.');
        if (nag && nag.message_id) trackAux(uid, nag.message_id); // SJ-4
        await showCartSummary(bot, chatId, uid);
        return;
      }
      session.step = 'customer';
      sessionStore.set(uid, session);
      await showSupplyCustomerPicker(bot, chatId, uid);
    } else if (action === 'transfer') {
      if (!auth.isAdmin(uid)) {
        const nag = await bot.sendMessage(chatId, '🚚 Transfers can be created by admins only.');
        if (nag && nag.message_id) trackAux(uid, nag.message_id); // SJ-4
        await showCartSummary(bot, chatId, uid);
        return;
      }
      // TRF-3 — hand the FULL cart to the transfer flow: every line
      // (design/shade/qty) carries over, so nothing is re-selected. The
      // flow jumps straight to the destination step. Relabel the leftover
      // cart message to a compact "Transfer Cart" so it reads as the
      // previous step rather than a stray supply cart.
      const transferCartText = await buildTransferCartText(session);
      await bot.editMessageText(transferCartText, {
        chat_id: chatId, message_id: callbackQuery.message.message_id, parse_mode: 'Markdown',
      }).catch(() => {});
      const transferLines = (session.cart || []).map((c) => ({ design: c.design, shade: c.shade, qty: c.quantity, shadeName: c.shadeName }));
      await clearDesignPreview(bot, chatId, uid);
      await disposeAux(bot, chatId, uid); // SJ-4 — before the transfer flow takes over
      sessionStore.clear(uid);
      await require('../flows/transferFlow').start(bot, chatId, uid, null, {
        from: session.warehouse,
        lines: transferLines,
        unit: 'package', // TRF-26 — a cart quantity counts bale numbers, opened bales included
        container: session.arrivalBatch || '', // …of this container only, when the cart was filtered to one
      });
    } else if (action === 'cancel') {
      await clearDesignPreview(bot, chatId, uid);
      // SJ-4 — sweep prompts before the session goes; spare the tapped card
      // (the tracked qty prompt carries this Cancel button) so the fold-edit
      // below lands on it instead of a deleted message.
      await disposeAux(bot, chatId, uid, { except: callbackQuery.message.message_id });
      sessionStore.clear(uid);
      // SJ-4 — fold the cancel notice into the tapped cart card.
      try {
        await bot.editMessageText('❌ Supply request cancelled.', {
          chat_id: chatId, message_id: callbackQuery.message.message_id,
          reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
        });
      } catch (_) {
        await bot.sendMessage(chatId, '❌ Supply request cancelled.');
      }
    } else if (action === 'back') {
      await showCartSummary(bot, chatId, uid);
    }

  /* ─── SUPPLY REQUEST FLOW: REMOVE CART ITEM ─── */
  } else if (data.startsWith('srf_rm:')) {
    const idx = parseInt(data.slice(7));
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;

    if (session.cart && idx >= 0 && idx < session.cart.length) {
      const removed = session.cart.splice(idx, 1)[0];
      // SHP-2 — the record photo says "<design> · <shade> · NB in cart".
      // If THAT line is the one being removed the caption is now false, so
      // the picture goes with it. A different line leaves it alone.
      if (session.recordPhotoId
        && String(session.recordDesign) === String(removed.design)
        && String(session.recordShade) === String(removed.shade)) {
        await bot.deleteMessage(chatId, session.recordPhotoId).catch(() => {});
        delete session.recordPhotoId;
        delete session.recordDesign;
        delete session.recordShade;
      }
      await bot.answerCallbackQuery(callbackQuery.id, { text: `Removed ${removed.design} ${shadeWords.keyWord(removed.shade)}.` });
    } else {
      await bot.answerCallbackQuery(callbackQuery.id);
    }
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    sessionStore.set(uid, session);
    await showCartSummary(bot, chatId, uid);

  /* ─── SUPPLY REQUEST FLOW: CUSTOMER ─── */
  } else if (data.startsWith('srf_cu:')) {
    const val = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);

    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;

    if (val === '__more__' || val === '__all__') {
      // CUS-3 — See More = the rest of THIS store's customers (buyers, then
      // 🆕); 🌐 All = every active customer, the door for an out-of-place sale.
      const customerScope = require('../services/customerScope');
      const everyone = val === '__all__';
      // CRM-R1 — 🌐 All is EVERYONE only for an admin; an employee gets every
      // customer of the store's REGION (blank-store customers included, as
      // CUS-3 does — a walk-in's store is not known yet).
      let scoped;
      let allHeader = '👤 All customers, every store:';
      if (everyone && !config.access.adminIds.includes(uid)) {
        const regionSvc = require('../services/customerRegion');
        const map = await regionSvc.regionMap();
        const rName = map.placeRegion.get(String(session.warehouse || '').trim().toUpperCase()) || '';
        const every = customerScope.forStore(await customersRepo.getAll(), '');
        const inRegion = (c) => {
          const stores = Array.isArray(c.stores) ? c.stores.filter(Boolean) : [];
          if (!stores.length) return true;
          return rName ? regionSvc.regionsOfStores(stores, map.placeRegion).has(rName) : customerScope.inStore(c, session.warehouse || '');
        };
        scoped = { all: every.all.filter(inRegion) };
        allHeader = `👤 All customers of ${rName || session.warehouse || 'this store'}:`;
      } else {
        scoped = customerScope.forStore(await customersRepo.getAll(), everyone ? '' : (session.warehouse || ''));
      }
      const cart = session.cart || [];
      const cartDesigns = [...new Set(cart.map((c) => c.design))];
      const topBuyers = await getTopBuyersForDesigns(cartDesigns);
      const suggestedSet = new Set(everyone ? [] : topBuyers.slice(0, 6));
      const remaining = scoped.all.filter((c) => !suggestedSet.has(c.name));
      const rows = [];
      for (let i = 0; i < remaining.length; i += 2) {
        const row = [{ text: customerScope.chipLabel(remaining[i]), callback_data: `srf_cu:${remaining[i].name}` }];
        if (remaining[i + 1]) row.push({ text: customerScope.chipLabel(remaining[i + 1]), callback_data: `srf_cu:${remaining[i + 1].name}` });
        rows.push(row);
      }
      if (!everyone && session.warehouse) rows.push([{ text: '🌐 All customers', callback_data: 'srf_cu:__all__' }]);
      rows.push([{ text: '⬅️ Back to top buyers', callback_data: 'srf_back:customer' }]);
      await editOrSendAnchored(bot, chatId, uid, everyone ? allHeader : '👤 All other customers of this store:', {
        reply_markup: { inline_keyboard: rows },
      });
      return;
    }

    if (val === '__new__') {
      // CUS-1 — stale button on an old card: creation moved to CRM.
      // FIX-SUPPLY — the tile is ➕ Add Contact since CON-1, and this step has
      // no typed search (only the chips), so the card promises neither.
      await editOrSendAnchored(bot, chatId, uid,
        '➕ New customers are added by an admin via 👥 CRM → ➕ Add Contact.\nExisting customers are picked from the list — tap ⬅️ Back to customers.', {
          reply_markup: { inline_keyboard: [[
            { text: '⬅️ Back to customers', callback_data: 'srf_back:customer' },
          ]] },
        });
      return;
    }
    session.customer = val;
    session.step = 'salesperson';
    sessionStore.set(uid, session);
    await showSupplySalespersonPicker(bot, chatId, uid, false);

  /* ─── SUPPLY REQUEST FLOW: SALESPERSON ─── */
  } else if (data.startsWith('srf_sp:')) {
    const val = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);

    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;

    if (val === '__more__') {
      await showSupplySalespersonPicker(bot, chatId, uid, true);
      return;
    }

    session.salesperson = val;
    // SRF-6 — "Who will supply it?" sits between the salesperson and payment.
    session.step = 'supplier';
    sessionStore.set(uid, session);
    await showSupplySupplierPicker(bot, chatId, uid, false);
  /* ─── SUPPLY REQUEST FLOW: SUPPLIER (SRF-6) ─── */
  } else if (data.startsWith('srf_su:')) {
    const val = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;
    if (val === '__more__') {
      await showSupplySupplierPicker(bot, chatId, uid, true);
      return;
    }
    if (val === '__admin__') {
      session.supplier = null;
    } else {
      const u = await usersRepository.findByUserId(val);
      if (!u) { await showSupplySupplierPicker(bot, chatId, uid, false); return; }
      session.supplier = { user_id: String(u.user_id), name: u.name || String(u.user_id) };
    }
    session.step = 'payment';
    sessionStore.set(uid, session);
    await showSupplyPaymentPicker(bot, chatId, uid);

  /* ─── SUPPLY REQUEST FLOW: PAYMENT ─── */
  } else if (data.startsWith('srf_pm:')) {
    const val = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);

    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;

    session.paymentMode = val;
    session.step = 'date';
    sessionStore.set(uid, session);
    await showSupplyDatePicker(bot, chatId, uid);

  /* ─── SUPPLY REQUEST FLOW: DATE PICKER ─── */
  } else if (data.startsWith('srf_dt')) {
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);

    if (data.startsWith('srf_dtcal:')) {
      const offset = parseInt(data.replace('srf_dtcal:', '') || '0');
      const rows = buildDatePicker('srf_dt', offset);
      rows.push([{ text: '⬅️ Back to dates', callback_data: 'srf_back:date' }]);
      await bot.answerCallbackQuery(callbackQuery.id);
      await bot.editMessageReplyMarkup({ inline_keyboard: rows }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    } else if (data.startsWith('srf_dtnav:')) {
      const offset = parseInt(data.replace('srf_dtnav:', ''));
      const rows = buildDatePicker('srf_dt', offset);
      rows.push([{ text: '⬅️ Back to dates', callback_data: 'srf_back:date' }]);
      await bot.answerCallbackQuery(callbackQuery.id);
      await bot.editMessageReplyMarkup({ inline_keyboard: rows }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    } else if (data.startsWith('srf_dtpick:')) {
      const dateStr = data.replace('srf_dtpick:', '');
      await bot.answerCallbackQuery(callbackQuery.id, { text: `Date: ${dateStr}` });
      await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

      if (session && session.type === 'supply_req_flow') {
        session.supplyDate = dateStr;
        sessionStore.set(uid, session);
        await showSupplyConfirmation(bot, chatId, uid);
      }
    }

  /* ─── SUPPLY REQUEST FLOW: DOCUMENT ─── */
  } else if (data.startsWith('srf_doc:')) {
    const val = data.slice(8);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;

    if (val === 'cancel') {
      await clearDesignPreview(bot, chatId, uid);
      await disposeAux(bot, chatId, uid, { except: callbackQuery.message.message_id }); // SJ-4
      sessionStore.clear(uid);
      // SJ-4 — fold the cancel notice into the tapped card.
      try {
        await bot.editMessageText('❌ Supply request cancelled.', {
          chat_id: chatId, message_id: callbackQuery.message.message_id,
          reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
        });
      } catch (_) {
        await bot.sendMessage(chatId, '❌ Supply request cancelled.');
      }
      return;
    }
    await finalizeSupplyRequest(bot, chatId, uid);

  /* ─── SUPPLY REQUEST FLOW: CONFIRM ─── */
  } else if (data.startsWith('srf_conf:')) {
    const val = data.slice(9);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id, { text: val === 'yes' ? 'Submitting...' : 'Cancelled.' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

    if (val === 'cancel') {
      await clearDesignPreview(bot, chatId, uid);
      await disposeAux(bot, chatId, uid, { except: callbackQuery.message.message_id }); // SJ-4
      sessionStore.clear(uid);
      // SJ-4 — fold the cancel notice into the tapped confirm card.
      try {
        await bot.editMessageText('❌ Supply request cancelled.', {
          chat_id: chatId, message_id: callbackQuery.message.message_id,
          reply_markup: { inline_keyboard: [menuNav.backToMenuRow()] },
        });
      } catch (_) {
        await bot.sendMessage(chatId, '❌ Supply request cancelled.');
      }
      return;
    }

    const session = sessionStore.get(uid);
    if (!session || session.type !== 'supply_req_flow') return;
    // Double-tap guard: the sweep awaits below widen the window between the
    // session check and clear() — a second Confirm tap must not queue a
    // duplicate approvable request.
    if (session._submitting) return;
    session._submitting = true;
    sessionStore.set(uid, session);

    const docInfo = { fileId: session.docFileId, type: session.docType, mime: session.docMime };
    const cart = session.cart || [];
    const actionJSON = {
      action: 'supply_request',
      warehouse: session.warehouse,
      arrivalBatch: session.arrivalBatch || '',
      productType: session.productType || 'fabric',
      cart,
      customer: session.customer,
      // CUS-2 — the typed/tapped picker resolves the entity id into the
      // session; ride it onto the queue row like the enrichment path does.
      customerId: session.customerId || '',
      salesperson: session.salesperson,
      // SRF-6 — the requester's pick of who will supply (null = admin chooses).
      requestedAssignee: session.supplier
        ? { user_id: String(session.supplier.user_id), name: session.supplier.name, ts: new Date().toISOString() }
        : null,
      paymentMode: session.paymentMode,
      salesDate: session.supplyDate,
      sale_doc_file_id: docInfo.fileId || null,
      sale_doc_type: docInfo.type || null,
      sale_doc_mime: docInfo.mime || null,
    };
    await clearDesignPreview(bot, chatId, uid);
    await disposeAux(bot, chatId, uid); // SJ-4 — prompts go; the receipt below remains
    sessionStore.clear(uid);

    const requestId = genId();
    const isAdmin = config.access.adminIds.includes(uid);
    const approvalReason = isAdmin ? '2nd admin approval required' : 'Admin approval required';

    // Stage-1 routing: supply requests now go to Dispatch first for
    // feasibility confirmation, THEN to admins. We tag the actionJSON
    // up front so the queue row carries its current stage at all
    // times (admin_review = ready for 2nd-admin tap).
    actionJSON.stage = 'dispatch_review';

    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, audit: false, userId: uid, actionJSON, riskReason: approvalReason,
    });
    if (!raised.created) return;
    await auditLogRepository.append('approval_queued', { requestId, reason: approvalReason }, uid);

    const userLabel = await getRequesterDisplayName(uid, null);
    // UX-2 — the shared cart block: the admin's copy keeps the category,
    // the requester's receipt drops it (owner, 11-Sep-2026).
    const cartRows = supplyCartRows(cart);
    const cartAdmin = cartFormat.formatCart(cartRows);
    const cartPlain = cartFormat.formatCart(cartRows, { showCategory: false });

    let summary = `Supply Request · 🏭 ${actionJSON.warehouse}\n\n${cartAdmin}\n`;
    summary += `👤 ${actionJSON.customer}\n`;
    summary += `🧑 ${actionJSON.salesperson}\n`;
    summary += `${require('../services/supplyAssign').supplierLine(actionJSON)}\n`;
    summary += `💳 ${actionJSON.paymentMode}\n`;
    summary += `📅 ${fmtDate(actionJSON.salesDate)}`;
    if (actionJSON.sale_doc_file_id) summary += `\n📎 Document attached`;

    // Try Stage 1 — notify Dispatch dept for confirmation.
    // notifyDispatchManagers self-heals (creates the Dispatch dept
    // row if missing) and excludes the requester. If no eligible
    // dispatch users exist, we fall through to the original direct-
    // to-admin notification so the request is never deadlocked.
    const queueItem = { requestId, user: uid, actionJSON };
    const stage1 = await approvalEvents.notifyDispatchManagers(bot, requestId, queueItem, uid);

    let stage1Skipped = false;
    if (!stage1.routed) {
      stage1Skipped = true;
      // Fallback: ensure actionJSON reflects the skip so admins
      // reviewing later don't see a phantom 'dispatch_review' tag.
      try {
        await approvalQueueRepository.updateActionJSON(requestId, { stage: 'admin_review', dispatchSkipped: true });
      } catch (_) {}

      const excludeId = isAdmin ? uid : undefined;
      await approvalEvents.notifyAdminsApprovalRequest(
        bot, requestId, userLabel, summary, approvalReason, excludeId,
        { prependNote: '⚠️ No active Dispatch members — Stage 1 confirmation skipped.' },
      );
      if (actionJSON.sale_doc_file_id) {
        for (const adminId of config.access.adminIds) {
          if (excludeId && String(adminId) === String(excludeId)) continue;
          try {
            if (actionJSON.sale_doc_type === 'photo') {
              await bot.sendPhoto(adminId, actionJSON.sale_doc_file_id, { caption: `📎 Bill for ${requestId}` });
            } else {
              await bot.sendDocument(adminId, actionJSON.sale_doc_file_id, { caption: `📎 Bill for ${requestId}` });
            }
          } catch (_) {}
        }
      }
    }

    const waitingFor = stage1Skipped
      ? (isAdmin ? '2nd admin approval' : 'admin approval')
      : 'Dispatch confirmation';
    // SJ-4 — seal the tapped confirm card into the submitted receipt instead
    // of stranding it above a fresh message with stale "Confirm?" text.
    const submittedText = `✅ Supply request submitted\n🏭 ${actionJSON.warehouse}\n\n${cartPlain}\n👤 ${actionJSON.customer}\n🧑 ${actionJSON.salesperson}\n🚚 ${actionJSON.requestedAssignee ? actionJSON.requestedAssignee.name : 'Admin to choose'}\n💳 ${actionJSON.paymentMode}\n📅 ${fmtDate(actionJSON.salesDate)}\n\n⏳ Waiting for ${waitingFor}.\nRef: ${shortRequestRef(requestId)}`;
    try {
      await bot.editMessageText(submittedText, {
        chat_id: chatId, message_id: callbackQuery.message.message_id, parse_mode: 'Markdown',
      });
    } catch (_) {
      await bot.sendMessage(chatId, submittedText, { parse_mode: 'Markdown' });
    }

  /* ─── ADMIN: ASSIGN DEPT / WAREHOUSE ─── */
  } else if (data.startsWith('adm:')) {
    const action = data.slice(4);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    if (!config.access.adminIds.includes(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

    if (action === 'assign_dept') {
      const users = await usersRepository.getAll();
      const rows = users.map((u) => {
        const depts = (Array.isArray(u.departments) && u.departments.length)
          ? u.departments.join(',')
          : (u.department || 'none');
        return [{ text: `${u.name || u.user_id} (${depts})`, callback_data: `adm_du:${u.user_id}` }];
      });
      sessionStore.set(uid, { type: 'adm_flow', action: 'assign_dept', step: 'pick_user' });
      await bot.sendMessage(chatId, '🏢 Select user to assign departments:', { reply_markup: { inline_keyboard: rows } });
    } else if (action === 'assign_wh') {
      const users = await usersRepository.getAll();
      const rows = users.map((u) => [{ text: `${u.name || u.user_id} (${u.warehouses.join(', ') || 'none'})`, callback_data: `adm_wu:${u.user_id}` }]);
      sessionStore.set(uid, { type: 'adm_flow', action: 'assign_wh', step: 'pick_user' });
      await bot.sendMessage(chatId, '🏭 Select user to assign warehouse:', { reply_markup: { inline_keyboard: rows } });
    } else if (action === 'add_user') {
      // Consolidated: legacy 2-field admin-flow add-user now launches the full
      // Add Employee flow (branch/dept/warehouses/role + dual-admin approval).
      const userAddFlow = require('../flows/userAddFlow');
      await userAddFlow.start(bot, chatId, String(uid), null, null);
    }

  } else if (data.startsWith('adm_du:')) {
    // Multi-toggle department picker (mirrors the warehouse picker's
    // ✅/⬜ pattern). Tapping a department flips it in/out of the
    // user's pending list; tapping 💾 Save persists the CSV.
    const targetUserId = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

    const depts = (await departmentsRepo.getAll()).filter((d) => d.status === 'active');
    const targetUser = await usersRepository.findByUserId(targetUserId);
    const current = (targetUser && Array.isArray(targetUser.departments) && targetUser.departments.length)
      ? targetUser.departments.slice()
      : (targetUser && targetUser.department ? [targetUser.department] : []);
    const rows = depts.map((d) => {
      const has = current.some((c) => String(c).trim().toLowerCase() === d.dept_name.toLowerCase());
      return [{ text: `${has ? '✅' : '⬜'} 🏢 ${d.dept_name}`, callback_data: `adm_dt:${targetUserId}|${d.dept_name}` }];
    });
    rows.push([{ text: '💾 Save', callback_data: `adm_ds:${targetUserId}` }]);
    rows.push([{ text: '⬅️ Back', callback_data: 'adm:assign_dept' }]);
    sessionStore.set(uid, { type: 'adm_flow', action: 'assign_dept', targetUserId, pendingDepartments: current });
    await bot.sendMessage(chatId, `🏢 Toggle departments for ${targetUser ? targetUser.name : targetUserId}:`, { reply_markup: { inline_keyboard: rows } });

  } else if (data.startsWith('adm_dt:')) {
    const [targetUserId, deptName] = data.slice(7).split('|');
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'adm_flow' || session.targetUserId !== targetUserId) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired. Re-open the user.' });
      return;
    }
    if (!session.pendingDepartments) session.pendingDepartments = [];
    const idx = session.pendingDepartments.findIndex((c) => String(c).trim().toLowerCase() === deptName.toLowerCase());
    if (idx >= 0) session.pendingDepartments.splice(idx, 1);
    else session.pendingDepartments.push(deptName);
    sessionStore.set(uid, session);

    const depts = (await departmentsRepo.getAll()).filter((d) => d.status === 'active');
    const rows = depts.map((d) => {
      const has = session.pendingDepartments.some((c) => String(c).trim().toLowerCase() === d.dept_name.toLowerCase());
      return [{ text: `${has ? '✅' : '⬜'} 🏢 ${d.dept_name}`, callback_data: `adm_dt:${targetUserId}|${d.dept_name}` }];
    });
    rows.push([{ text: '💾 Save', callback_data: `adm_ds:${targetUserId}` }]);
    rows.push([{ text: '⬅️ Back', callback_data: 'adm:assign_dept' }]);
    await bot.answerCallbackQuery(callbackQuery.id, { text: `${idx >= 0 ? 'Removed' : 'Added'} ${deptName}` });
    await bot.editMessageReplyMarkup({ inline_keyboard: rows }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

  } else if (data.startsWith('adm_ds:')) {
    const targetUserId = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'adm_flow' || session.targetUserId !== targetUserId) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return;
    }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Saving...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

    const finalDepts = (session.pendingDepartments || []).map((d) => String(d).trim()).filter(Boolean);
    const ok = await usersRepository.updateDepartment(targetUserId, finalDepts);
    if (ok) {
      const list = finalDepts.length ? finalDepts.join(', ') : '(none)';
      await bot.sendMessage(chatId, `✅ User ${targetUserId} departments saved: *${list}*.`, { parse_mode: 'Markdown' });
    } else {
      await bot.sendMessage(chatId, `⚠️ User ${targetUserId} not found in Users sheet. Add them first.`);
    }
    sessionStore.clear(uid);

  } else if (data.startsWith('adm_wu:')) {
    const targetUserId = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

    const user = await usersRepository.findByUserId(targetUserId);
    const current = user ? user.warehouses : [];
    // WH-R1 — a removed store is offered only to a person who holds it (ticked, marked, last).
    const whReg = require('../services/warehouseRegistry');
    const removedWh = await whReg.removedSet('lenient');
    const warehouses = whReg.pickableIn(removedWh, await inventoryRepository.getWarehouses());
    for (const w of current) if (whReg.isIn(removedWh, w) && !warehouses.includes(w)) warehouses.push(w);
    const rows = warehouses.map((w) => {
      const has = current.includes(w);
      return [{ text: `${has ? '✅' : '⬜'} ${w}${whReg.markIn(removedWh, w)}`, callback_data: `adm_wt:${targetUserId}|${w}` }];
    });
    rows.push([{ text: '💾 Save', callback_data: `adm_ws:${targetUserId}` }]);
    sessionStore.set(uid, { type: 'adm_flow', action: 'assign_wh', targetUserId, pendingWarehouses: [...current], heldAtStart: [...current] });
    await bot.sendMessage(chatId, `🏭 Toggle warehouses for ${user ? user.name : targetUserId}:`, { reply_markup: { inline_keyboard: rows } });

  } else if (data.startsWith('adm_wt:')) {
    const [targetUserId, wh] = data.slice(7).split('|');
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'adm_flow') return;

    if (!session.pendingWarehouses) session.pendingWarehouses = [];
    // WH-R1 — a removed store can be ticked back only by a person who held it.
    const whReg = require('../services/warehouseRegistry');
    const removedWh = await whReg.removedSet('lenient');
    const heldWh = session.heldAtStart || session.pendingWarehouses;
    if (whReg.isIn(removedWh, wh) && !heldWh.includes(wh) && !session.pendingWarehouses.includes(wh)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: `${wh} was removed. It cannot be given to anyone.` });
      return;
    }
    const idx = session.pendingWarehouses.indexOf(wh);
    if (idx >= 0) { session.pendingWarehouses.splice(idx, 1); }
    else { session.pendingWarehouses.push(wh); }
    sessionStore.set(uid, session);

    const warehouses = whReg.pickableIn(removedWh, await inventoryRepository.getWarehouses());
    for (const w of heldWh) if (whReg.isIn(removedWh, w) && !warehouses.includes(w)) warehouses.push(w);
    const rows = warehouses.map((w) => {
      const has = session.pendingWarehouses.includes(w);
      return [{ text: `${has ? '✅' : '⬜'} ${w}${whReg.markIn(removedWh, w)}`, callback_data: `adm_wt:${targetUserId}|${w}` }];
    });
    rows.push([{ text: '💾 Save', callback_data: `adm_ws:${targetUserId}` }]);
    await bot.answerCallbackQuery(callbackQuery.id, { text: `${idx >= 0 ? 'Removed' : 'Added'} ${wh}` });
    await bot.editMessageReplyMarkup({ inline_keyboard: rows }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});

  } else if (data.startsWith('adm_ws:')) {
    const targetUserId = data.slice(7);
    const chatId = callbackQuery.message.chat.id;
    const uid = String(callbackQuery.from.id);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'adm_flow') return;

    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Saving...' });
    // WH-R1 — the check and the write run together under the removal's assign
    // lock (services/storeAssign; no Telegram call inside it): a store ADDED
    // here is checked strictly, a held one is kept, a list of removed stores
    // only is refused.
    const listWh = [...(session.pendingWarehouses || [])];
    const savedWh = await require('../services/storeAssign').saveUserStores(targetUserId, listWh, { heldAtStart: session.heldAtStart || [] });
    if (savedWh.why === 'unreadable') {
      await bot.sendMessage(chatId, '⚠️ Nothing was saved: the warehouse list could not be checked just now. Tap 💾 Save again.');
      return;
    }
    if (savedWh.why === 'all_removed') {
      await bot.sendMessage(chatId, '⚠️ Nothing was saved: every store left on this list was removed. Tick a store that is in use, or untick the removed one as well.');
      return;
    }
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    if (savedWh.why === 'removed') {
      await bot.sendMessage(chatId, `⚠️ Nothing was saved: ${savedWh.name} was removed. Open the list again.`);
      sessionStore.clear(uid);
      return;
    }

    const ok = savedWh.found;
    if (ok) {
      await bot.sendMessage(chatId, `✅ Warehouses for ${targetUserId} updated: ${listWh.join(', ') || 'none'}`, { parse_mode: 'Markdown' });
    } else {
      await bot.sendMessage(chatId, `⚠️ User ${targetUserId} not found.`);
    }
    sessionStore.clear(uid);

  } else {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Unknown action.' });
  }
}

async function handleAdminFlowText(_bot, _chatId, _userId, _text, _session) {
  // The legacy 2-field add-user text steps were retired (USR onboarding
  // cleanup): all add-user paths now go through the anchored Add Employee
  // flow (flows/userAddFlow.js), which handles its own text input. No
  // adm_flow action currently collects free-text, so this is a no-op guard.
  return false;
}

/* ─── DESIGN ASSET FLOW (Catalog hub) ─────────────────────────────────────
 * Anyone with the activity can submit a product photo for a design. The
 * upload is queued for 2-admin approval (admin → 2nd admin). On approval,
 * the labeled photo becomes the "active" asset and is served to consumer
 * pickers (sample / supply / order / update price / reports / stock).
 *
 * Session shape (sessionStore):
 *   {
 *     type: 'design_asset_flow',
 *     step: 'design' | 'shade_count' | 'shade_names' | 'photo' | 'preview',
 *     design, shadeCount, shadeNames[],
 *     rawBufferB64, labeledBufferB64,        // encoded buffers (memory-only TTL session)
 *     stagedRequestId,
 *     flowMessageId,
 *   }
 *
 * Callback prefixes: dap:* (design-asset-photo).
 * Manage hub callback prefixes: dam:* (design-asset-manage).
 */

const DAP_MAX_SHADES = 20;
const DAP_MAX_DESIGN_LEN = 30;

// 30 minutes — photo upload involves stepping away to take pictures, so the
// usual 5-min default is far too tight. Carried forward by sessionStore.set
// as long as the session is read-modify-written (the pattern this flow uses).
const DESIGN_ASSET_TTL_MS = 30 * 60 * 1000;

async function startDesignAssetUploadFlow(bot, chatId, userId, opts = {}) {
  sessionStore.clear(userId);
  sessionStore.set(userId, {
    type: 'design_asset_flow',
    step: 'design',
    shadeNames: [],
    ttlMs: DESIGN_ASSET_TTL_MS,
  });
  // PWK-1 — a Photo Work chip opens the door already set to its design (as a
  // tap on that design's chip would); a design not in Inventory gets the picker.
  if (opts.design) {
    const want = String(opts.design).trim().toUpperCase();
    let found = null;
    try {
      found = (await inventoryRepository.getDistinctDesigns())
        .map((d) => String(d.design || '').trim())
        .find((d) => d && d.toUpperCase() === want) || null;
    } catch (_) { /* no stock read — the picker below */ }
    if (found) {
      await pickDesignAssetDesign(bot, chatId, userId, sessionStore.get(userId), found);
      return;
    }
  }
  await showDesignAssetDesignPicker(bot, chatId, userId);
}

/** PWK-1 — one design chosen (its picker chip, or a Photo Work chip): on to the container step. */
async function pickDesignAssetDesign(bot, chatId, userId, session, design) {
  session.design = design;
  sessionStore.set(userId, session);
  await showDesignAssetContainerPicker(bot, chatId, userId);
}

async function showDesignAssetDesignPicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  let designs = [];
  try {
    const raw = await inventoryRepository.getDistinctDesigns();
    designs = [...new Set(raw.map((d) => (d.design || '').trim()).filter(Boolean))].sort();
  } catch (_) { /* ignore — show free-text fallback */ }

  // Already-photographed designs are not blocked, but we mark them so admins
  // know they're replacing the existing photo.
  let activeDesigns = new Set();
  try {
    const active = await designAssetsRepo.list('active');
    activeDesigns = new Set(active.map((a) => String(a.design).toUpperCase()));
  } catch (_) {}

  // PGN-1 — 24 a page (the old cap), never silently cut.
  const pg = listPager.paginate(designs, session.designPage, 24);
  session.designPage = pg.page;
  const visible = pg.items;
  const rows = [];
  for (let i = 0; i < visible.length; i += 3) {
    const row = [];
    for (let j = i; j < Math.min(i + 3, visible.length); j++) {
      const d = visible[j];
      const tick = activeDesigns.has(d.toUpperCase()) ? '✓ ' : '';
      row.push({ text: `${tick}${d}`, callback_data: `dap:dpick:${d.slice(0, DAP_MAX_DESIGN_LEN)}` });
    }
    rows.push(row);
  }
  const nav = listPager.navRow(pg, (n) => `dap:dpg:${n}`);
  if (nav.length) rows.push(nav);
  rows.push([{ text: '✏️ Type a design number', callback_data: 'dap:dtype' }]);
  rows.push([{ text: '❌ Cancel', callback_data: 'dap:cancel' }]);

  const text = '📷 *Upload Product Photo*\n\nStep 1 / 4 — Pick a design number.\n_(✓ = photo already exists; submitting again will replace it after admin approval)_'
    + listPager.pageSuffix(pg, '\n\n');
  // PGN-1 — drawn on the flow's own message, so a page tap edits it in
  // place; the first draw has no id yet and sends, as before.
  const sent = await editOrSend(bot, chatId, session.flowMessageId, text, {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  });
  if (sent && sent.message_id) session.flowMessageId = sent.message_id;
  sessionStore.set(userId, session);
}

/**
 * CAT-C1 — Step 2/4: which shipment container does this photo show?
 * Same design can carry different shades per container, so photos are
 * keyed by (design, batch). Index-based callbacks (64-byte safe); the
 * label list rides in the session. "Generic" = blank batch (legacy look,
 * shown on container-less screens as fallback).
 */
async function showDesignAssetContainerPicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  let batches = [];
  try {
    batches = (await inventoryRepository.getArrivalBatches())
      .map((c) => c.batch)
      .filter((b) => b && b !== inventoryRepository.UNLABELLED_BATCH);
  } catch (_) { /* chips optional — Generic is always available */ }
  session.containerChoices = batches;
  sessionStore.set(userId, session);
  const rows = [];
  for (let i = 0; i < batches.length; i += 2) {
    const row = [{ text: `🚢 ${batches[i]}`, callback_data: `dap:ct:${i}` }];
    if (batches[i + 1]) row.push({ text: `🚢 ${batches[i + 1]}`, callback_data: `dap:ct:${i + 1}` });
    rows.push(row);
  }
  rows.push([{ text: '🌐 Generic (all containers)', callback_data: 'dap:ct:generic' }]);
  rows.push([{ text: '❌ Cancel', callback_data: 'dap:cancel' }]);
  await editOrSendAnchored(bot, chatId, userId,
    `📷 *Upload Product Photo*\n\nStep 2 / 4 — Which container (shipment) does *${session.design}* look like in this photo?\n_Shades can differ per shipment — the photo shows only for the container you pick._`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/**
 * Build the canonical example shade-list strings shown in the prompt.
 * If the asset already has structured shades (replace flow), seed the
 * example with those numbers so the employee can simply edit. Otherwise
 * fall back to a generic 1..N sample.
 */
function _buildShadeExamples(seedShades) {
  const SAMPLE_NAMES = ['White', 'Beige', 'Brown', 'Olive', 'Burgundy', 'Purple', 'Sky', 'Cream', 'Navy', 'Forest', 'Off-white', 'Black', 'Gold', 'Silver', 'Wine', 'Teal', 'Coral', 'Mint', 'Charcoal', 'Tan'];
  const fallbackCount = 8;
  if (Array.isArray(seedShades) && seedShades.length) {
    const numbered = seedShades.map((s, i) => `${s.number}:${s.name || SAMPLE_NAMES[i] || ('Shade' + (i + 1))}`).join(', ');
    return { numbered, plain: seedShades.map((s, i) => s.name || SAMPLE_NAMES[i] || ('Shade' + (i + 1))).join(', ') };
  }
  const numbered = Array.from({ length: fallbackCount }, (_, i) => `${i + 1}:${SAMPLE_NAMES[i] || ('Shade' + (i + 1))}`).join(', ');
  const plain    = Array.from({ length: fallbackCount }, (_, i) => SAMPLE_NAMES[i] || ('Shade' + (i + 1))).join(', ');
  return { numbered, plain };
}

/**
 * Parse the user's shade-names reply into canonical [{number, name}].
 *
 * Supported formats (auto-detected per entry):
 *   - "3:Dark Green"     → {number: 3,  name: "Dark Green"}
 *   - "3=Dark Green"     → {number: 3,  name: "Dark Green"}
 *   - "Dark Green"       → {number: i+1, name: "Dark Green"}   (positional fallback)
 *
 * Returns { ok: true, shades: [...] } or { ok: false, reason: "…" }.
 */
function parseShadeReply(text, expectedCount) {
  const parts = text.split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { ok: false, reason: 'Got an empty list — please send shade names.' };
  const shades = [];
  const seen = new Set();
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    const m = raw.match(/^\s*(\d+)\s*[:=]\s*(.+?)\s*$/);
    let number, name;
    if (m) {
      number = parseInt(m[1], 10);
      name = m[2];
    } else {
      number = i + 1;
      name = raw;
    }
    if (!Number.isFinite(number) || number <= 0) {
      return { ok: false, reason: `Entry "${raw}" has an invalid number.` };
    }
    if (seen.has(number)) {
      return { ok: false, reason: `Number ${number} is repeated — each tab number must appear only once.` };
    }
    if (!name) {
      return { ok: false, reason: `Entry "${raw}" is missing a name.` };
    }
    seen.add(number);
    shades.push({ number, name: name.slice(0, 30) });
  }
  if (Number.isFinite(expectedCount) && expectedCount > 0 && shades.length !== expectedCount) {
    return { ok: false, reason: `Got ${shades.length} entries but expected ${expectedCount} (you said ${expectedCount} shades).` };
  }
  shades.sort((a, b) => a.number - b.number);
  return { ok: true, shades };
}

function formatShadesPreview(shades) {
  if (!Array.isArray(shades) || !shades.length) return '_(none)_';
  return shades.map((s) => `${s.number}. ${s.name}`).join(' • ');
}

/**
 * CAT-P1 — ask whether an incoming photo JOINS the design's catalogue as a
 * new page or REPLACES what is already there.
 *
 * Only asked when there is something to replace: a design with no active
 * photo for this container has nothing to choose between, so it never sees
 * this step. Answering "replace" reproduces the pre-CAT-P1 behaviour
 * exactly, which is why that is also what an unanswered session defaults to.
 *
 * @returns {Promise<boolean>} true when the question was asked (caller stops)
 */
async function showDesignAssetPageChoice(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || !session.design) return false;
  let pages;
  try {
    pages = await designAssetsRepo.findActivePages(session.design, session.arrivalBatch || '');
  } catch (e) {
    // Never block an upload on this lookup — fall through to the old path.
    logger.warn(`design_asset_flow: page lookup failed for ${session.design} — ${e.message}`);
    return false;
  }
  if (!pages.length) return false;

  const where = session.arrivalBatch ? ` (container *${session.arrivalBatch}*)` : '';
  const shown = pages.length === 1 ? '1 catalogue page' : `${pages.length} catalogue pages`;
  session.step = 'page_choice';
  sessionStore.set(userId, session);
  await bot.sendMessage(chatId,
    `📸 *${session.design}* already has ${shown}${where}.\n\nIs this photo another page, or a better shot of what is there?`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: `➕ Add as page ${pages.length + 1}`, callback_data: 'dap:page:add' }],
          [{ text: '♻️ Replace the existing photo', callback_data: 'dap:page:replace' }],
          [{ text: '✖ Cancel', callback_data: 'dap:cancel' }],
        ],
      },
    });
  return true;
}

async function showDesignAssetPhotoPrompt(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'photo';
  sessionStore.set(userId, session);
  await editOrSend(bot, chatId, session.flowMessageId,
    `📷 *Upload Product Photo*\n\n` +
    `✓ Design: *${session.design}*${session.arrivalBatch ? `\n✓ Container: *${session.arrivalBatch}*` : '\n✓ Container: 🌐 generic'}\n\n` +
    `Step 3 / 4 — *Send the product photo* now (as a Telegram photo, not a file).\n\n` +
    `💡 Lay shades L→R with paper tabs (numbers/letters) visible on each — you'll map them to colours in the next step using the photo as reference.`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '❌ Cancel', callback_data: 'dap:cancel' }]] } });
}

/**
 * Step 3/3 — after the photo has been processed and shown, prompt the
 * employee to map physical tab numbers to shade names. The labeled photo
 * sits directly above this prompt in the chat, so the employee can
 * read tab numbers off it directly.
 */
async function showDesignAssetShadeNamesPromptAfterPhoto(bot, chatId, userId, seedShades) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'shade_names';
  sessionStore.set(userId, session);
  const ex = _buildShadeExamples(seedShades);
  await bot.sendMessage(chatId,
    `📷 *Upload Product Photo*\n\n` +
    `✓ Design: *${session.design}*\n` +
    `✓ Photo received\n\n` +
    `Step 4 / 4 — *Enter shade numbers + names*, comma-separated, in the order they appear in the photo above.\n\n` +
    `🅰 *Numbered* (use the physical tab numbers visible on the photo):\n` +
    `\`${ex.numbered}\`\n\n` +
    `🅱 *Or plain names* (sequential 1…N is auto-assigned):\n` +
    `\`${ex.plain}\`\n\n` +
    `Tip: count is taken from your input — no need to specify it separately.\n` +
    `Or type *skip* for generic names (Shade 1, Shade 2, …).`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
      [{ text: '⏭ Skip — use generic names', callback_data: 'dap:skipnames' }],
      [{ text: '❌ Cancel', callback_data: 'dap:cancel' }],
    ] } });
}

/** After a photo is received, generate the labeled preview and ask for confirmation. */
async function processDesignAssetPhoto(bot, chatId, userId, telegramFileId) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'design_asset_flow') return;

  await bot.sendMessage(chatId, '⏳ Processing photo (downloading + stamping design number)…');

  let dl;
  try {
    dl = await downloadTelegramFile(bot, telegramFileId);
  } catch (e) {
    logger.error('design_asset_flow: download failed', e.message);
    await bot.sendMessage(chatId, `⚠️ Could not download photo: ${e.message}\n\nPlease try sending it again, or type "cancel" to abort.`);
    return;
  }

  // Stage upload uses a placeholder shade list ([{1, "Shade 1"}]) — the
  // real list will arrive in step 3/3 and replace this. The photo itself,
  // Drive uploads, and the labeled Sharp render are produced now so the
  // employee can see the labeled photo while typing shade names.
  let staged;
  try {
    staged = await designAssetsService.stageUpload({
      design: session.design,
      rawBuffer: dl.buffer,
      shades: [{ number: 1, name: 'Shade 1' }],   // placeholder, overwritten in step 3/3
      uploadedBy: userId,
    });
  } catch (e) {
    logger.error('design_asset_flow: stageUpload failed', e.message);
    await bot.sendMessage(chatId, `⚠️ Could not process photo: ${e.message}\n\nPlease try a different image, or type "cancel" to abort.`);
    return;
  }

  // Stash the staged result on the session (without buffers — we re-fetch
  // from Drive at preview/submit time using the file ids).
  session.staged = {
    design: staged.design,
    productType: staged.productType,
    shadeCount: staged.shadeCount,
    shades: staged.shades,
    shadeNames: staged.shadeNames,
    rawDriveFileId: staged.rawDriveFileId,
    rawDriveUrl: staged.rawDriveUrl,
    labeledDriveFileId: staged.labeledDriveFileId,
    labeledDriveUrl: staged.labeledDriveUrl,
    uploadedBy: staged.uploadedBy,
    uploadedAt: staged.uploadedAt,
  };
  // Send the labeled photo (no buttons) so the employee can read tab
  // numbers off it while typing shade names. Cache the file_id so the
  // preview message in step 3/3 can use it instantly.
  try {
    const sent = await bot.sendPhoto(chatId, staged.labeledBuffer, {
      caption: `📷 *${staged.design}* — photo ready.`,
      parse_mode: 'Markdown',
    });
    if (sent && sent.photo && sent.photo.length) {
      session.previewFileId = sent.photo[sent.photo.length - 1].file_id;
    }
  } catch (e) {
    logger.warn('design_asset_flow: labeled photo send failed', e.message);
  }
  // Seed example numbers from any prior asset for this design (replace flow).
  let seed = null;
  try {
    const prior = await designAssetsRepo.findActive(session.design);
    if (prior && prior.shades && prior.shades.length) seed = prior.shades;
  } catch (_) {}
  sessionStore.set(userId, session);

  // ── AUTO-DETECT shades using OpenAI Vision ─────────────────────────────
  // This is an *optional* convenience layered on top of the existing
  // manual-input flow. If the model returns a high-confidence list, we
  // show the employee a "Looks right — proceed" button. Otherwise (or
  // on any failure) we silently fall back to manual N:name input.
  let detection = null;
  try {
    const statusMsg = await bot.sendMessage(chatId, '🤖 Auto-detecting shades from the photo…').catch(() => null);
    detection = await colorDetector.detectShadesFromPhoto(dl.buffer, 'image/jpeg');
    if (statusMsg && statusMsg.message_id) {
      bot.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
    }
  } catch (e) {
    logger.warn(`design_asset_flow: auto-detect failed for ${session.design}: ${e.message}`);
    detection = null;
  }

  if (detection && detection.shades && detection.shades.length && detection.confidence >= 0.5) {
    // Stash the proposal on the session so the "Proceed" callback can
    // commit it. We don't overwrite session.staged.shades yet — the
    // employee must explicitly accept first.
    session.detectedShades = detection.shades;
    session.detectionConfidence = detection.confidence;
    session.step = 'awaiting_detection_confirm';
    sessionStore.set(userId, session);
    await showDesignAssetDetectionProposal(bot, chatId, userId);
    return;
  }

  // Detection unavailable or low-confidence → fall through to manual input.
  await showDesignAssetShadeNamesPromptAfterPhoto(bot, chatId, userId, seed);
}

/**
 * Step 3a / 3 — show the auto-detected shade proposal with two choices:
 *   ✅ Proceed (use these shades as-is) → jumps directly to preview
 *   ✏️ Type manually                    → falls into the existing N:name flow
 */
async function showDesignAssetDetectionProposal(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || !session.detectedShades) return;
  const lines = formatShadesPreview(session.detectedShades);
  const conf = Math.round((session.detectionConfidence || 0) * 100);
  await bot.sendMessage(chatId,
    `🤖 *Auto-detected ${session.detectedShades.length} shade${session.detectedShades.length === 1 ? '' : 's'}* (confidence ${conf}%)\n\n` +
    `${lines}\n\n` +
    `If this matches the photo, tap *Proceed*. Otherwise tap *Type manually* to enter the list yourself.`,
    {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [
        [{ text: '✅ Proceed — looks right',     callback_data: 'dap:autoaccept' }],
        [{ text: '✏️ Type manually',              callback_data: 'dap:manual' }],
        [{ text: '❌ Cancel',                     callback_data: 'dap:cancel' }],
      ] },
    });
}

/**
 * Send (or re-send) the labeled preview with action buttons. Used after a
 * fresh photo is processed and after an in-place edit of shade metadata.
 */
async function sendDesignAssetPreview(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || !session.staged) return;
  const staged = session.staged;
  const previewLines = formatShadesPreview(staged.shades);
  const caption = `📷 *Preview — ${staged.design}* (${staged.shadeCount} shades)\n\n${previewLines}\n\nSubmit for admin approval, edit the numbers/names, or retake the photo.`;
  const kb = { inline_keyboard: [
    [{ text: '✅ Submit for approval',          callback_data: 'dap:submit' }],
    [{ text: '✏️ Edit shade numbers / names',   callback_data: 'dap:editmeta' }],
    [{ text: '🔁 Retake photo',                  callback_data: 'dap:retake' }],
    [{ text: '❌ Cancel',                        callback_data: 'dap:cancel' }],
  ] };
  // First time: send the labeled buffer directly (Drive may not be public-readable yet to Telegram).
  // Subsequent edits: prefer the cached previewFileId for instant resend.
  const photoSrc = session.previewFileId
    || (staged.labeledDriveFileId ? `https://drive.google.com/uc?export=download&id=${staged.labeledDriveFileId}` : null);
  // If we have neither, the upload pipeline failed earlier — bail.
  if (!photoSrc && !session._labeledBuffer) {
    await bot.sendMessage(chatId, '⚠️ Preview unavailable. Tap retake or cancel.', { parse_mode: 'Markdown' });
    return;
  }
  try {
    const sent = await bot.sendPhoto(chatId, photoSrc || session._labeledBuffer, {
      caption, parse_mode: 'Markdown', reply_markup: kb,
    });
    if (sent && sent.photo && sent.photo.length) {
      session.previewFileId = sent.photo[sent.photo.length - 1].file_id;
      sessionStore.set(userId, session);
    }
  } catch (e) {
    logger.error('design_asset_flow: preview send failed', e.message);
    await bot.sendMessage(chatId, '⚠️ Preview could not be sent, but the photo was processed. Reply *submit* to send for approval, *edit* to redo names, or *cancel* to abort.', { parse_mode: 'Markdown' });
  }
}

async function submitDesignAssetForApproval(bot, chatId, userId, msg) {
  const session = sessionStore.get(userId);
  if (!session || !session.staged) {
    await bot.sendMessage(chatId, '⚠️ No staged upload to submit. Start again with "Upload Product Photo".');
    return;
  }
  const staged = session.staged;
  const requestId = require('crypto').randomUUID();

  try {
    await designAssetsService.persistPending({
      design: staged.design,
      productType: staged.productType,
      shadeCount: staged.shadeCount,
      shades: staged.shades,
      shadeNames: staged.shadeNames,
      rawDriveFileId: staged.rawDriveFileId,
      rawDriveUrl: staged.rawDriveUrl,
      labeledDriveFileId: staged.labeledDriveFileId,
      labeledDriveUrl: staged.labeledDriveUrl,
      // Persist the Telegram file_id captured during the upload preview.
      // This makes the asset serveable even when Drive uploads have
      // failed (e.g. Drive API disabled). Without this, getPhotoForSend
      // has no Drive id to download from and the picker shows nothing.
      telegramFileId: session.previewFileId || '',
      uploadedBy: staged.uploadedBy,
      uploadedAt: staged.uploadedAt,
      // CAT-C1 — which shipment container this photo shows ('' = generic).
      arrivalBatch: session.arrivalBatch || '',
    }, requestId);
  } catch (e) {
    logger.error('design_asset_flow: persistPending failed', e.message);
    await bot.sendMessage(chatId, `⚠️ Could not save the asset: ${e.message}`);
    return;
  }

  // Risk: design_asset_upload always requires 2-admin approval (anyone uploads).
  // APG-1 — raised through the gate. `guard: false`: this door has already
  // written its pending asset under THIS id (persistPending above), so a
  // second tap must stay its own request — merging it would strand that
  // record with no request to approve or reject it.
  const raised = await require('../services/approvalGate').raise({
    requestId, fresh: true, audit: false, guard: false,
    userId: userId,
    actionJSON: {
      action: 'design_asset_upload',
      design: staged.design,
      productType: staged.productType,
      shadeCount: staged.shadeCount,
      shades: staged.shades,
      shadeNames: staged.shadeNames,
      labeledDriveUrl: staged.labeledDriveUrl,
      uploaderUserId: userId,
      arrivalBatch: session.arrivalBatch || '',
      // CAT-P1 — 'add_page' keeps the design's existing pages alive beside
      // this one; anything else (including an older request with no field
      // at all) means replace, which is the pre-CAT-P1 behaviour.
      catalogMode: session.catalogMode === 'add_page' ? 'add_page' : 'replace',
    },
    riskReason: 'Product-photo asset must be approved before it appears to consumers.',
  });
  if (!raised.created) return;
  await auditLogRepository.append('approval_queued', { requestId, action: 'design_asset_upload', design: staged.design }, userId);

  const userLabel = await getRequesterDisplayName(userId, msg);
  const isAdm = config.access.adminIds.includes(userId);
  // CAT-P1 — the approver is deciding between two different outcomes (a page
  // JOINS the design's card, a replacement RETIRES what is there), so the
  // card must say which. Silence would read as the old replace-always.
  const addingPage = session.catalogMode === 'add_page';
  const summary = `Product photo: ${staged.design} (${staged.shadeCount} shades)`
    + (addingPage ? ' — NEW PAGE, keeps the existing photo' : '');
  const previewPhoto = session.previewFileId || (staged.labeledDriveFileId ? `https://drive.google.com/uc?export=download&id=${staged.labeledDriveFileId}` : null);
  const previewLines = formatShadesPreview(staged.shades);
  await approvalEvents.notifyAdminsApprovalRequest(
    bot, requestId, userLabel, summary,
    'Product-photo asset must be approved before it appears to consumers.',
    isAdm ? userId : undefined,
    previewPhoto ? { previewPhoto, previewCaption: `📷 *${staged.design}* — preview\n${previewLines}` } : {},
  );

  sessionStore.clear(userId);
  const approverLabel = isAdm ? '2nd admin' : 'admin';
  await bot.sendMessage(chatId,
    `✅ *Submitted for approval*\n\nDesign: *${staged.design}*\nShades: *${staged.shadeCount}*\n${addingPage ? 'Adding as: *a new page*\n' : ''}Request ID: \`${requestId}\`\n\n⏳ Waiting for ${approverLabel}. You'll be notified when the photo goes live.`,
    { parse_mode: 'Markdown' });
}

/** Handle text input during design_asset_flow. Returns true if handled. */
async function handleDesignAssetTextStep(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'design_asset_flow') return false;

  if (text.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '❌ Upload cancelled.');
    return true;
  }
  if (session.step === 'preview' && text.toLowerCase() === 'submit') {
    await submitDesignAssetForApproval(bot, chatId, userId, null);
    return true;
  }
  // If the user types while we're waiting for them to tap "Proceed" or
  // "Type manually" on the auto-detection card, treat the typing as an
  // implicit "type manually" and route them into the standard
  // shade-names handler with their text already in hand.
  if (session.step === 'awaiting_detection_confirm') {
    const seed = session.detectedShades || null;
    delete session.detectedShades;
    delete session.detectionConfidence;
    session.step = 'shade_names';
    sessionStore.set(userId, session);
    // Fall through to shade_names handling below by re-invoking ourselves
    // — this avoids duplicating the parse / validation logic.
    return await handleDesignAssetTextStep(bot, chatId, userId, text);
  }
  if (session.step === 'manage_search') {
    const q = text.trim().toUpperCase();
    if (!q) {
      await bot.sendMessage(chatId, '⚠️ Type a design number to search.');
      return true;
    }
    sessionStore.clear(userId);
    const row = await designAssetsRepo.findActive(q);
    if (row) {
      await showDesignAssetDetail(bot, chatId, userId, q);
    } else {
      let actives = [];
      try { actives = await designAssetsRepo.list('active'); } catch (_) {}
      const partials = actives.filter((a) => a.design.toUpperCase().includes(q)).slice(0, 8);
      if (partials.length) {
        const rows = partials.map((a) => [{ text: `📷 ${a.design} — ${a.shadeCount} shades`, callback_data: `dam:view:${a.design.slice(0, 30)}` }]);
        rows.push([{ text: '◀️ Back', callback_data: 'dam:back' }]);
        await bot.sendMessage(chatId,
          `🔎 No exact match for *${q}*. Similar designs:`,
          { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
      } else {
        await bot.sendMessage(chatId,
          `🔎 No design found matching *${q}*.`,
          { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'dam:back' }]] } });
      }
    }
    return true;
  }
  if (session.step === 'design_typing') {
    const d = text.trim();
    if (!d || d.length > DAP_MAX_DESIGN_LEN) {
      await bot.sendMessage(chatId, `⚠️ Enter a non-empty design number (≤ ${DAP_MAX_DESIGN_LEN} chars).`);
      return true;
    }
    session.design = d;
    sessionStore.set(userId, session);
    await showDesignAssetContainerPicker(bot, chatId, userId);
    return true;
  }
  if (session.step === 'shade_names') {
    // Step 3/3 — photo already staged. Update shades on the staged record
    // and jump straight to the final preview.
    if (!session.staged) {
      // Defensive: if step is shade_names but no staged photo, restart at photo step.
      await bot.sendMessage(chatId, '⚠️ The photo step was missed. Please send the photo first.');
      session.step = 'photo';
      sessionStore.set(userId, session);
      return true;
    }
    let shades;
    if (text.toLowerCase() === 'skip') {
      // Default to a single placeholder shade; admin can edit before submit.
      shades = [{ number: 1, name: 'Shade 1' }];
    } else {
      const parsed = parseShadeReply(text, null); // count derived from input
      if (!parsed.ok) {
        await bot.sendMessage(chatId,
          `⚠️ ${parsed.reason}\n\nUse *N:name* (e.g. \`3:Dark Green, 4:Beige, …\`) or plain names. Or tap *Skip*.`,
          { parse_mode: 'Markdown' });
        return true;
      }
      shades = parsed.shades;
    }
    session.staged.shades = shades;
    session.staged.shadeCount = shades.length;
    session.staged.shadeNames = shades.map((s) => s.name);
    session.step = 'preview';
    sessionStore.set(userId, session);
    await sendDesignAssetPreview(bot, chatId, userId);
    return true;
  }
  if (session.step === 'edit_meta' && session.staged) {
    // In-flow edit before submission: photo already processed, just rewrite shades.
    if (text.toLowerCase() === 'skip') {
      session.staged.shades = Array.from({ length: session.staged.shadeCount }, (_, i) =>
        ({ number: i + 1, name: `Shade ${i + 1}` })
      );
      session.staged.shadeNames = session.staged.shades.map((s) => s.name);
    } else {
      const parsed = parseShadeReply(text, null); // count may change on edit
      if (!parsed.ok) {
        await bot.sendMessage(chatId,
          `⚠️ ${parsed.reason}\n\nUse *N:name* or plain names, comma-separated.`,
          { parse_mode: 'Markdown' });
        return true;
      }
      session.staged.shades = parsed.shades;
      session.staged.shadeCount = parsed.shades.length;
      session.staged.shadeNames = parsed.shades.map((s) => s.name);
    }
    session.step = 'preview';
    sessionStore.set(userId, session);
    await bot.sendMessage(chatId, '✅ Updated. Re-rendering preview…');
    await sendDesignAssetPreview(bot, chatId, userId);
    return true;
  }
  if (session.step === 'edit_names' && session.editingDesign) {
    // Manage-hub edit (post-approval): touches the persisted active asset.
    let shades;
    if (text.toLowerCase() === 'skip') {
      const row = await designAssetsRepo.findActive(session.editingDesign);
      if (!row) { await bot.sendMessage(chatId, `⚠️ No active asset for ${session.editingDesign}.`); sessionStore.clear(userId); return true; }
      shades = Array.from({ length: row.shadeCount || 1 }, (_, i) => ({ number: i + 1, name: `Shade ${i + 1}` }));
    } else {
      const parsed = parseShadeReply(text, null);
      if (!parsed.ok) {
        await bot.sendMessage(chatId,
          `⚠️ ${parsed.reason}\n\nUse *N:name* or plain names, comma-separated. Type *cancel* to abort.`,
          { parse_mode: 'Markdown' });
        return true;
      }
      shades = parsed.shades;
    }
    try {
      const row = await designAssetsRepo.findActive(session.editingDesign);
      if (!row) {
        await bot.sendMessage(chatId, `⚠️ No active asset for ${session.editingDesign}.`);
      } else {
        await designAssetsRepo.setShades(row.rowIndex, shades);
        await bot.sendMessage(chatId,
          `✅ Shades updated for *${session.editingDesign}*.\n${formatShadesPreview(shades)}`,
          { parse_mode: 'Markdown' });
      }
    } catch (e) {
      await bot.sendMessage(chatId, `⚠️ Update failed: ${e.message}`);
    }
    sessionStore.clear(userId);
    return true;
  }
  return false;
}

/** Handle photo upload for design_asset_flow. Returns true if handled. */
async function handleDesignAssetPhotoMessage(bot, chatId, userId, msg) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'design_asset_flow' || session.step !== 'photo') return false;
  if (!msg.photo || !msg.photo.length) {
    await bot.sendMessage(chatId, '⚠️ Please send the image as a *photo* (not a file/document).', { parse_mode: 'Markdown' });
    return true;
  }
  const largest = msg.photo[msg.photo.length - 1];
  await processDesignAssetPhoto(bot, chatId, userId, largest.file_id);
  return true;
}

/* ─── MANAGE PRODUCT PHOTOS (admin) ─── */

async function startManageDesignPhotos(bot, chatId, userId, messageId) {
  await showManageDesignPhotosPage(bot, chatId, userId, 0, messageId);
}

async function showDesignAssetDetail(bot, chatId, userId, design, callerMessageId) {
  if (!config.access.adminIds.includes(userId)) {
    await bot.sendMessage(chatId, 'Admin only.');
    return;
  }
  const row = await designAssetsRepo.findActive(design);
  if (!row) {
    await bot.sendMessage(chatId, `⚠️ No active photo for ${design}.`);
    return;
  }

  // Delete the caller message (list/previous photo) to replace it in place.
  if (callerMessageId) {
    await bot.deleteMessage(chatId, callerMessageId).catch(() => {});
  }

  const photoSrc = row.telegramFileId
    ? row.telegramFileId
    : (row.labeledDriveFileId ? `https://drive.google.com/uc?export=download&id=${row.labeledDriveFileId}` : '');
  const caption = `📷 *${row.design}* — ${row.productType}\nShades (${row.shadeCount}):\n${formatShadesPreview(row.shades || [])}\nUploaded by: ${row.uploadedBy} • ${fmtDate(row.uploadedAt) || row.uploadedAt}\nApproved by: ${row.approvedBy || '_(legacy)_'}`;
  const kb = { inline_keyboard: [
    [{ text: '🔁 Replace photo',         callback_data: `dam:replace:${row.design.slice(0, 30)}` }],
    [{ text: '✏️ Edit shade names',      callback_data: `dam:editnames:${row.design.slice(0, 30)}` }],
    [{ text: '🔍 Diagnose dispatch',     callback_data: `dam:diag:${row.design.slice(0, 30)}` }],
    [{ text: '🗑️ Deactivate',            callback_data: `dam:deact:${row.design.slice(0, 30)}` }],
    [{ text: '◀️ Back',                  callback_data: 'dam:back' }],
  ] };
  if (photoSrc) {
    try {
      const sent = await bot.sendPhoto(chatId, photoSrc, { caption, parse_mode: 'Markdown', reply_markup: kb });
      if (!row.telegramFileId && sent && sent.photo && sent.photo.length) {
        designAssetsService.cacheTelegramFileId(row.rowIndex, sent.photo[sent.photo.length - 1].file_id).catch(() => {});
      }
      return;
    } catch (e) {
      logger.warn(`showDesignAssetDetail sendPhoto failed: ${e.message}`);
    }
  }
  await bot.sendMessage(chatId, caption, { parse_mode: 'Markdown', reply_markup: kb });
}

/** Handle dap:* and dam:* callbacks. Returns true if handled. */
async function handleDesignAssetCallback(bot, callbackQuery) {
  const data = callbackQuery.data || '';
  const uid = String(callbackQuery.from.id);
  const chatId = callbackQuery.message.chat.id;

  /* DAP — upload flow */
  if (data === 'dap:cancel') {
    sessionStore.clear(uid);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    await bot.sendMessage(chatId, '❌ Upload cancelled.');
    return true;
  }
  if (data === 'dap:dtype') {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    session.step = 'design_typing';
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    await editOrSend(bot, chatId, session.flowMessageId,
      `📷 *Upload Product Photo*\n\nStep 1 / 4 — Type the design number (e.g. \`9006\`).`,
      { parse_mode: 'Markdown' });
    return true;
  }
  if (data.startsWith('dap:dpg:')) {
    // PGN-1 — a page of the design picker, redrawn in place.
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    session.designPage = parseInt(data.slice('dap:dpg:'.length), 10) || 0;
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    await showDesignAssetDesignPicker(bot, chatId, uid);
    return true;
  }
  if (data.startsWith('dap:dpick:')) {
    const design = data.slice('dap:dpick:'.length);
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    await bot.answerCallbackQuery(callbackQuery.id);
    await pickDesignAssetDesign(bot, chatId, uid, session, design);
    return true;
  }
  // CAT-C1 — container pick (index into session.containerChoices, or generic).
  if (data.startsWith('dap:ct:')) {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    const pick = data.slice('dap:ct:'.length);
    if (pick === 'generic') {
      session.arrivalBatch = '';
    } else {
      const idx = parseInt(pick, 10);
      const b = Array.isArray(session.containerChoices) ? session.containerChoices[idx] : undefined;
      if (b === undefined) {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired — start again.', show_alert: true });
        return true;
      }
      session.arrivalBatch = b;
    }
    delete session.containerChoices;
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    // CAT-P1 — if this (design, container) already has catalogue pages, the
    // uploader must say which this photo is: another PAGE of the shade card,
    // or a REPLACEMENT of what is there. Asked here, after the container is
    // known, because pages belong to a (design, container) pair. A design
    // with no photo yet skips straight to the photo prompt as before.
    if (await showDesignAssetPageChoice(bot, chatId, uid)) return true;
    await showDesignAssetPhotoPrompt(bot, chatId, uid);
    return true;
  }
  // CAT-P1 — the answer to that question.
  if (data === 'dap:page:add' || data === 'dap:page:replace') {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    session.catalogMode = data === 'dap:page:add' ? 'add_page' : 'replace';
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id,
      { text: session.catalogMode === 'add_page' ? 'Adding as a new page' : 'Replacing the existing photo' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] },
      { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    await showDesignAssetPhotoPrompt(bot, chatId, uid);
    return true;
  }
  if (data === 'dap:skipnames') {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow' || !session.staged) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    // Single placeholder shade — admin can edit before submitting.
    session.staged.shades = [{ number: 1, name: 'Shade 1' }];
    session.staged.shadeCount = 1;
    session.staged.shadeNames = ['Shade 1'];
    session.step = 'preview';
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    await sendDesignAssetPreview(bot, chatId, uid);
    return true;
  }
  // ── AUTO-DETECT: accept the model's shade proposal verbatim and skip
  // straight to the preview step. The employee can still hit "Edit shade
  // numbers / names" on the preview if they spot any small mismatch.
  if (data === 'dap:autoaccept') {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow' || !session.staged || !session.detectedShades) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    const shades = session.detectedShades;
    session.staged.shades = shades;
    session.staged.shadeCount = shades.length;
    session.staged.shadeNames = shades.map((s) => s.name);
    session.step = 'preview';
    delete session.detectedShades;
    delete session.detectionConfidence;
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Using detected shades' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    await sendDesignAssetPreview(bot, chatId, uid);
    return true;
  }
  // ── AUTO-DETECT: reject the proposal and fall through to manual N:name
  // input. The proposal is still useful as a "starting point" — we seed
  // the manual prompt's example block with it.
  if (data === 'dap:manual') {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    const seed = session.detectedShades || null;
    delete session.detectedShades;
    delete session.detectionConfidence;
    session.step = 'shade_names';
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    await showDesignAssetShadeNamesPromptAfterPhoto(bot, chatId, uid, seed);
    return true;
  }
  if (data === 'dap:editmeta') {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow' || !session.staged) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    session.step = 'edit_meta';
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    const current = formatShadesPreview(session.staged.shades);
    await bot.sendMessage(chatId,
      `✏️ *Edit shade numbers / names — ${session.staged.design}*\n\n` +
      `Current:\n${current}\n\n` +
      `Reply with the corrected list, comma-separated. Use *N:name* to set the physical tab number, e.g.\n` +
      `\`3:Dark Green, 4:Beige, 5:Dark Brown, 6:Olive, 7:Purple, 8:Sky Blue, 9:Cream, 10:Navy, 11:Green, 12:White\`\n\n` +
      `Or plain names if numbering should stay 1…N. Type *skip* for generic names.`,
      { parse_mode: 'Markdown' });
    return true;
  }
  if (data === 'dap:retake') {
    const session = sessionStore.get(uid);
    if (!session || session.type !== 'design_asset_flow') {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired.' });
      return true;
    }
    session.step = 'photo';
    delete session.staged;
    delete session.previewFileId;
    sessionStore.set(uid, session);
    await bot.answerCallbackQuery(callbackQuery.id);
    await bot.sendMessage(chatId, '📷 Send the new photo now.');
    return true;
  }
  if (data === 'dap:submit') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Submitting...' });
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: callbackQuery.message.message_id }).catch(() => {});
    await submitDesignAssetForApproval(bot, chatId, uid, callbackQuery.message);
    return true;
  }

  /* DAM — manage flow (admin) */
  if (data === 'dam:back') {
    await bot.answerCallbackQuery(callbackQuery.id);
    // Delete the photo message (the one this callback is attached to).
    await bot.deleteMessage(chatId, callbackQuery.message.message_id).catch(() => {});
    await startManageDesignPhotos(bot, chatId, uid, null);
    return true;
  }
  if (data === 'dam:noop') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Pending items appear in the admin approval feed.' });
    return true;
  }
  if (data.startsWith('dam:pg:')) {
    const page = parseInt(data.slice('dam:pg:'.length), 10) || 0;
    await bot.answerCallbackQuery(callbackQuery.id);
    await showManageDesignPhotosPage(bot, chatId, uid, page, callbackQuery.message.message_id);
    return true;
  }
  if (data === 'dam:search') {
    if (!config.access.adminIds.includes(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return true;
    }
    await bot.answerCallbackQuery(callbackQuery.id);
    sessionStore.set(uid, { type: 'design_asset_flow', step: 'manage_search', shadeNames: [], ttlMs: DESIGN_ASSET_TTL_MS });
    await bot.sendMessage(chatId,
      '🔎 *Search Manage Photos*\n\nType a design number to jump to it.\nType *cancel* to go back.',
      { parse_mode: 'Markdown' });
    return true;
  }
  if (data.startsWith('dam:view:')) {
    const design = data.slice('dam:view:'.length);
    await bot.answerCallbackQuery(callbackQuery.id);
    await showDesignAssetDetail(bot, chatId, uid, design, callbackQuery.message.message_id);
    return true;
  }
  if (data.startsWith('dam:replace:')) {
    const design = data.slice('dam:replace:'.length);
    if (!config.access.adminIds.includes(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return true;
    }
    await bot.answerCallbackQuery(callbackQuery.id);
    sessionStore.clear(uid);
    sessionStore.set(uid, { type: 'design_asset_flow', step: 'photo', design, shadeNames: [], ttlMs: DESIGN_ASSET_TTL_MS });
    // Send a fresh prompt instance so the next step has a flowMessageId to edit.
    const sent = await bot.sendMessage(chatId, '📷 *Upload Product Photo*\n\nLoading…', { parse_mode: 'Markdown' });
    if (sent && sent.message_id) {
      const s = sessionStore.get(uid);
      if (s) { s.flowMessageId = sent.message_id; sessionStore.set(uid, s); }
    }
    // CAT-C1 — re-uploads also declare which container the photo shows.
    await showDesignAssetContainerPicker(bot, chatId, uid);
    return true;
  }
  if (data.startsWith('dam:editnames:')) {
    const design = data.slice('dam:editnames:'.length);
    if (!config.access.adminIds.includes(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return true;
    }
    await bot.answerCallbackQuery(callbackQuery.id);
    sessionStore.set(uid, { type: 'design_asset_flow', step: 'edit_names', editingDesign: design, shadeNames: [], ttlMs: DESIGN_ASSET_TTL_MS });
    const row = await designAssetsRepo.findActive(design);
    const cur = row ? formatShadesPreview(row.shades || []) : '_(none)_';
    await bot.sendMessage(chatId,
      `✏️ *Edit shade numbers / names — ${design}*\n\n` +
      `Current:\n${cur}\n\n` +
      `Reply with the new list, comma-separated. Use *N:name* to set the physical tab number, e.g.\n` +
      `\`3:Dark Green, 4:Beige, 5:Dark Brown, …\`\n\n` +
      `Or plain names if numbering should stay 1…N. Type *cancel* to abort.`,
      { parse_mode: 'Markdown' });
    return true;
  }
  if (data.startsWith('dam:diag:')) {
    const design = data.slice('dam:diag:'.length);
    if (!config.access.adminIds.includes(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return true;
    }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Running…' });
    await runDesignAssetDiagnostic(bot, chatId, design);
    return true;
  }
  if (data.startsWith('dam:deact:')) {
    const design = data.slice('dam:deact:'.length);
    if (!config.access.adminIds.includes(uid)) {
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
      return true;
    }
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Deactivating...' });
    try {
      const row = await designAssetsRepo.findActive(design);
      if (row) {
        await designAssetsRepo.updateStatus(row.rowIndex, 'inactive', uid);
        await bot.sendMessage(chatId, `🗑️ Photo for *${design}* deactivated. Pickers will fall back to text-only until a new photo is uploaded.`, { parse_mode: 'Markdown' });
      } else {
        await bot.sendMessage(chatId, `⚠️ No active photo for ${design}.`);
      }
    } catch (e) {
      await bot.sendMessage(chatId, `⚠️ Deactivate failed: ${e.message}`);
    }
    return true;
  }

  return false;
}

/**
 * Best-effort: send the active product photo as a *preview* message before
 * the next picker step (shade / quantity). Decorative only — never blocks
 * or interferes with the existing in-place edit flow. Falls back silently
 * if no photo is on file or sending fails.
 *
 * When `userId` is given and the photo lands successfully, we also clear
 * `session.flowMessageId`. This is critical: in-place edits target an
 * existing message at its original chronological slot; if we leave the
 * old flowMessageId in place, the *edited* picker stays above the freshly
 * sent photo. Clearing it forces the next picker render to be a brand-new
 * send, so the chat order becomes (photo) → (picker) — which is what the
 * user expects.
 *
 * Called from design-tap callback sites in supply-request, sample,
 * update-price, order, and report flows. Reports pass no userId and
 * are unaffected (they don't use flowMessageId anyway).
 */
async function maybeSendDesignPreview(bot, chatId, design, captionExtra, userId) {
  try {
    if (!design) return false;
    // Delete any previous design-preview photo so we never leave stale
    // photos for older designs hanging in the chat when the user picks
    // a different design or hits "Back to designs".
    if (userId) {
      const prior = sessionStore.get(userId);
      if (prior && prior.previewMessageId) {
        await bot.deleteMessage(chatId, prior.previewMessageId).catch(() => {});
        prior.previewMessageId = null;
        sessionStore.set(userId, prior);
      }
    }
    const captionPrefix = captionExtra ? `${captionExtra}\n` : '';
    // CAT-C1 — container-scoped flows (supply, bundle sale) carry
    // session.arrivalBatch: show THAT container's photo or the pending
    // notice, never another shipment's shades. The '(unlabelled)' sentinel
    // and container-less flows resolve to the newest active photo.
    let arrivalBatch;
    if (userId) {
      const s = sessionStore.get(userId);
      if (s && s.arrivalBatch && s.arrivalBatch !== inventoryRepository.UNLABELLED_BATCH) {
        arrivalBatch = s.arrivalBatch;
      }
    }
    // SRF-5 — under "All containers" the pages of every container show; the
    // caption names which ones, so no page passes as another shipment's.
    let where = arrivalBatch ? ` · 🚢 ${arrivalBatch}` : '';
    if (!arrivalBatch) {
      try {
        const pages = await designAssetsRepo.findActivePages(design);
        const labels = [...new Set(pages.map((p) => String(p.arrivalBatch || '').trim()).filter(Boolean))];
        if (labels.length) where = ` · 🚢 ${labels.join(' + ')}`;
      } catch (_) { /* caption only */ }
    }
    const sent = await designAssetsService.sendDesignPhoto({
      bot, chatId, design, arrivalBatch,
      caption: `${captionPrefix}📷 *${design}*${where}`,
      returnSentMessage: true,
    });
    if (!sent) {
      logger.info(`maybeSendDesignPreview(${design}): no active asset or send failed`);
      return false;
    }
    if (userId) {
      const session = sessionStore.get(userId);
      if (session) {
        // Clear flowMessageId so the next picker is a brand-new send
        // *below* this photo (chronological order = photo first, then
        // picker). Track the photo id so we can delete it on navigation.
        if (session.flowMessageId) session.flowMessageId = null;
        if (sent && sent.message_id) session.previewMessageId = sent.message_id;
        sessionStore.set(userId, session);
      }
    }
    return true;
  } catch (e) {
    logger.warn(`maybeSendDesignPreview failed for ${design}: ${e.message}`);
    return false;
  }
}

/** Helper: delete the active preview photo (if any) and clear the session ref. */
/**
 * IDR-2 — offer the existing people this Telegram account could BE.
 *
 * Solid records only, never free text (owner rule: "no recommendation, no
 * guessing, only solid customers"), so the picker lists real CUS-1
 * customers or real Contacts nodes and nothing else. The person's own
 * name is used to sort likely matches to the top, but every record stays
 * reachable — a guess must never hide the right answer.
 *
 * @param {'customer'|'contact'} kind
 */
async function showPendingUserLinkPicker(bot, chatId, adminId, pu, kind) {
  const { mdEscape } = require('../utils/flowKit');
  const who = [pu.first_name, pu.last_name].filter(Boolean).join(' ') || pu.username || pu.telegram_id;
  let records = [];
  try {
    if (kind === 'customer') {
      const rows = await require('../services/crmService').listCustomers();
      records = (rows || [])
        .filter((c) => (c.status || 'active') !== 'inactive')
        .map((c) => ({ id: c.customer_id, name: c.name }));
    } else if (kind === 'marketer') {
      // MYP-1 §16 — real Marketers-sheet people only. A new marketer is
      // registered through the Marketers hub first (register_marketer
      // approval), then linked from this card.
      const rows = await require('../repositories/marketersRepository').getAll();
      records = (rows || [])
        .filter((m) => String(m.status || '').toLowerCase() === 'active')
        .map((m) => ({ id: m.marketer_id, name: m.name }));
    } else {
      const rows = await require('../repositories/contactsRepository').getAll();
      records = (rows || [])
        .filter((c) => (c.status || 'active') === 'active')
        .map((c) => ({ id: c.contact_id, name: c.name }));
    }
  } catch (e) {
    logger.warn(`pu link picker (${kind}): ${e.message}`);
    await bot.sendMessage(chatId, `⚠️ Could not read the ${kind} list — try again in a moment.`);
    return;
  }
  records = records.filter((r) => r.id && r.name);
  if (!records.length) {
    await bot.sendMessage(chatId,
      `No ${kind} records exist yet, so there is nothing to link *${mdEscape(who)}* to.\n\n`
      + (kind === 'marketer'
        ? 'Register the marketer first (🧑\u200d💼 Marketers hub → Register Marketer, two-admin approved), then link this account from 👥 Pending users.'
        : `Create the ${kind} first, then link this account from 👥 Pending users.`),
      { parse_mode: 'Markdown' });
    return;
  }

  // Likely matches first — same words in the name — then everything else.
  const needle = who.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const score = (n) => needle.reduce((s, w) => s + (n.toLowerCase().includes(w) ? 1 : 0), 0);
  records.sort((a, b) => score(b.name) - score(a.name) || a.name.localeCompare(b.name, 'en'));

  const session = sessionStore.get(adminId) || {};
  session.type = 'pu_link_flow';
  session.step = 'pick';
  session._puLink = { telegram_id: pu.telegram_id, kind, who, options: records.slice(0, 24) };
  sessionStore.set(adminId, session);

  const rows = session._puLink.options.map((r, i) => ([{
    text: `${kind === 'customer' ? '🤝' : kind === 'marketer' ? '📣' : '🕸'} ${r.name}`.slice(0, 60),
    callback_data: `pu:link:${i}`,
  }]));
  rows.push([{ text: '✖ Cancel', callback_data: 'pu:linkcancel' }]);
  await bot.sendMessage(chatId,
    `🔗 *Link ${mdEscape(who)}*\n🆔 \`${pu.telegram_id}\`\n\n`
    + `Which ${kind} is this?${records.length > 24 ? `\n\n_Showing the first 24 of ${records.length}._` : ''}`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/**
 * SHP-1 — once a quantity is chosen the morphed shade photo is finished
 * with: its caption becomes a one-line record of what was added and it is
 * DETACHED from the session (previewMessageId null), so a later visit to
 * the same design can never morph a stale bubble above the cart.
 *
 * SHP-2b — the caption states the CART LINE's total, not this tap's
 * delta. addToCart MERGES a repeat of the same design+shade into the
 * existing line, and re-picking a shade is reachable precisely through
 * the re-attached Add More path below, so captioning the delta made the
 * one surviving bubble contradict the cart card right under it.
 *
 * SHP-2 (owner, 11-Sep-2026) — the message id is REMEMBERED as
 * `recordPhotoId` even so. Detached means "not the live preview any
 * more"; it does not mean orphaned. The flow keeps exactly ONE photo
 * bubble on screen: ➕ Add More on the same design re-attaches this one
 * and morphs it back into the shade picker (see the `srf_cart:add`
 * branch), and every other move re-renders through `clearDesignPreview`,
 * which deletes it. Before SHP-2 the id was simply dropped, so each
 * added line left its picture stranded and they stacked up.
 * Best-effort throughout.
 */
async function detachShadePhotoAfterQuantity(bot, chatId, userId, qty) {
  const session = sessionStore.get(userId);
  if (!session || !session.previewMessageId || !session.previewIsPhoto) return;
  const mid = session.previewMessageId;
  session.previewMessageId = null;
  session.previewIsPhoto = false;
  // SHP-2 — whose picture this is, so only the same design re-attaches it
  // and only its own cart line can invalidate it.
  session.recordPhotoId = mid;
  session.recordDesign = session.currentDesign;
  session.recordShade = session.currentShade;
  sessionStore.set(userId, session);
  // SHP-2b — both callers run addToCart before this, so the cart already
  // holds the merged figure; `qty` is only the fallback if the line cannot
  // be found.
  const line = (session.cart || []).find((c) => c.design === session.currentDesign
    && String(c.shade) === String(session.currentShade));
  const inCart = line ? line.quantity : qty;
  try {
    await bot.editMessageCaption(
      `✅ *${session.currentDesign}* · *${formatShadeRef(session.currentShade, session.currentShadeName)}* · ${unitDisplayService.formatCounts({ bales: inCart })} in cart`,
      { chat_id: chatId, message_id: mid, parse_mode: 'Markdown', reply_markup: { inline_keyboard: [] } });
  } catch (_) { /* the picture stays as it is */ }
}

async function clearDesignPreview(bot, chatId, userId) {
  if (!userId) return;
  const session = sessionStore.get(userId);
  if (!session) return;
  let touched = false;
  if (session.previewMessageId) {
    await bot.deleteMessage(chatId, session.previewMessageId).catch(() => {});
    session.previewMessageId = null;
    session.previewIsPhoto = false;
    touched = true;
  }
  // SHP-2 — the "· 1B in cart" record of the last added line. It is not
  // the live preview (detachShadePhotoAfterQuantity let it go), but it is
  // still this flow's picture: every caller of clearDesignPreview is about
  // to render a different screen, so the bubble goes with the screen it
  // belonged to. The one path that keeps it — ➕ Add More on the same
  // design — re-attaches it as previewMessageId first and never lands here.
  if (session.recordPhotoId) {
    await bot.deleteMessage(chatId, session.recordPhotoId).catch(() => {});
    delete session.recordPhotoId;
    delete session.recordDesign;
    delete session.recordShade;
    touched = true;
  }
  // CAT-P1 — a multi-page design leaves an ALBUM above the picker. It is a
  // separate message from the one previewMessageId tracks, so clearing only
  // that id would strand the pages on screen as the flow moved on.
  if (Array.isArray(session._auxMsgIds) && session._auxMsgIds.length) {
    for (const mid of session._auxMsgIds) {
      await bot.deleteMessage(chatId, mid).catch(() => {});
    }
    session._auxMsgIds = [];
    touched = true;
  }
  if (touched) sessionStore.set(userId, session);
}

/**
 * Admin diagnostic — given a design number, walk through every step of
 * the photo dispatch pipeline and report exactly where it succeeds or
 * fails. Used to debug "I approved but no photo appears" reports.
 */
async function runDesignAssetDiagnostic(bot, chatId, design) {
  const lines = [];
  const tag = (icon, msg) => lines.push(`${icon} ${msg}`);
  tag('🔍', `*Diagnostic — ${design}*`);
  lines.push('');

  // 1. Sheet read.
  let allRows;
  try {
    allRows = await designAssetsRepo.getAll();
    tag('✅', `DesignAssets sheet read: ${allRows.length} total row${allRows.length === 1 ? '' : 's'}`);
  } catch (e) {
    tag('❌', `DesignAssets sheet read failed: ${e.message}`);
    await sendLong(bot, chatId, lines.join('\n'), { parse_mode: 'Markdown' });
    return;
  }

  // 2. Filter for this design.
  const matching = allRows.filter((r) => String(r.design).toUpperCase() === String(design).toUpperCase());
  if (!matching.length) {
    tag('❌', `No row matches design *${design}* (case-insensitive).`);
    tag('💡', 'Either the upload was never persisted, or the Design column has different text. Check the DesignAssets sheet directly.');
    await sendLong(bot, chatId, lines.join('\n'), { parse_mode: 'Markdown' });
    return;
  }
  tag('✅', `Found ${matching.length} row${matching.length === 1 ? '' : 's'} for ${design}:`);
  for (const r of matching) {
    const tfid = r.telegramFileId ? `cached(${r.telegramFileId.slice(0, 12)}…)` : '(none)';
    const drv = r.labeledDriveFileId ? `labeled(${r.labeledDriveFileId.slice(0, 12)}…)` : (r.rawDriveFileId ? `raw(${r.rawDriveFileId.slice(0, 12)}…)` : '(no drive id)');
    lines.push(`  • row ${r.rowIndex}: status=*${r.status}*, shades=${r.shadeCount}, telegram_file_id=${tfid}, drive=${drv}`);
  }

  // 3. findActive.
  const active = matching.find((r) => r.status === 'active');
  if (!active) {
    tag('❌', 'No row has status *active*. Pickers will not show a photo.');
    tag('💡', 'If this is supposed to be approved, an admin can run 🖼️ Manage Product Photos and confirm the latest row is marked active. If row exists but is "pending", the approval execution failed — check the bot logs.');
    await sendLong(bot, chatId, lines.join('\n'), { parse_mode: 'Markdown' });
    return;
  }
  tag('✅', `Active row: row ${active.rowIndex}`);

  // 4. Try the dispatch pipeline.
  let dispatchInfo;
  try {
    dispatchInfo = await designAssetsService.getPhotoForSend(design);
  } catch (e) {
    tag('❌', `getPhotoForSend threw: ${e.message}`);
    await sendLong(bot, chatId, lines.join('\n'), { parse_mode: 'Markdown' });
    return;
  }
  if (!dispatchInfo) {
    tag('❌', 'getPhotoForSend returned null — neither cached file_id nor Drive download succeeded.');
    tag('💡', 'Check the bot logs for "Drive download failed" — usually means the GOOGLE_CREDENTIALS_JSON service account does not have read access to the Drive folder.');
    await sendLong(bot, chatId, lines.join('\n'), { parse_mode: 'Markdown' });
    return;
  }
  tag('✅', `Dispatch path: *${dispatchInfo.photoSource}*` + (dispatchInfo.photoSource === 'drive_buffer' ? ` (${(dispatchInfo.photo && dispatchInfo.photo.length) || 0} bytes)` : ''));

  // 5. Actually try to send the photo and report.
  try {
    const sent = await bot.sendPhoto(chatId, dispatchInfo.photo, {
      caption: `📷 *${design}* — diagnostic test send (source: ${dispatchInfo.photoSource})`,
      parse_mode: 'Markdown',
    });
    tag('✅', 'sendPhoto succeeded.');
    if (dispatchInfo.photoSource !== 'telegram_file_id' && sent && sent.photo && sent.photo.length) {
      const fid = sent.photo[sent.photo.length - 1].file_id;
      try {
        await designAssetsRepo.setTelegramFileId(active.rowIndex, fid);
        tag('💾', `Cached new file_id (${fid.slice(0, 12)}…) — subsequent sends will be instant.`);
      } catch (e) {
        tag('⚠️', `Send worked but file_id cache write failed: ${e.message}`);
      }
    }
  } catch (e) {
    tag('❌', `sendPhoto failed: ${e.message}`);
    tag('💡', 'Common causes: bot has no permission for this chat; Drive URL returns HTML interstitial (use Buffer path); image too large.');
  }

  await sendLong(bot, chatId, lines.join('\n'), { parse_mode: 'Markdown' });
}

/* ─── DESIGN ASSET FLOW: View-on-demand button (Reports / Stock) ───
 * Consumers in list views show a 🖼 View button per design. Tapping it
 * sends the photo as a follow-up message without disturbing the report.
 */
async function handleDesignAssetViewCallback(bot, callbackQuery) {
  const data = callbackQuery.data || '';
  if (!data.startsWith('dav:')) return false;
  const design = data.slice('dav:'.length);
  const uid = String(callbackQuery.from.id);
  const chatId = callbackQuery.message.chat.id;
  await bot.answerCallbackQuery(callbackQuery.id, { text: 'Loading photo…' });
  const ok = await designAssetsService.sendDesignPhoto({ bot, chatId, design });
  if (!ok) {
    await bot.sendMessage(chatId, `📷 No product photo on file for ${design}. An admin can add one via 📷 Catalog → Upload Product Photo.`);
  }
  return true;
}

/* ═══════════════════════════════════════════════════════════════════════
 * CATALOG: Browse / Search / Stats — additional tappable options
 * ═══════════════════════════════════════════════════════════════════════ */

const DAB_PAGE_SIZE = 8;

async function startBrowseCatalog(bot, chatId, userId, messageId) {
  const session = sessionStore.get(userId);
  if (session && session.type !== 'catalog_browse') sessionStore.clear(userId);
  sessionStore.set(userId, { type: 'catalog_browse', page: 0, filter: null });
  await showCatalogBrowsePage(bot, chatId, userId, 0, messageId);
}

async function showCatalogBrowsePage(bot, chatId, userId, page, messageId) {
  const session = sessionStore.get(userId);

  let actives = [];
  try { actives = await designAssetsRepo.list('active'); } catch (_) {}
  if (!actives.length) {
    if (messageId) await bot.deleteMessage(chatId, messageId).catch(() => {});
    const sent = await bot.sendMessage(chatId,
      '📖 *Browse Catalog*\n\n_No product photos in the catalog yet._',
      { parse_mode: 'Markdown' });
    if (session && sent) { session.flowMessageId = sent.message_id; sessionStore.set(userId, session); }
    return;
  }

  let filtered = actives;
  if (session && session.filter) {
    const f = session.filter.toLowerCase();
    filtered = actives.filter((a) => (a.productType || '').toLowerCase() === f);
  }
  filtered.sort((a, b) => a.design.localeCompare(b.design, undefined, { numeric: true }));

  const totalPages = Math.max(1, Math.ceil(filtered.length / DAB_PAGE_SIZE));
  if (page < 0) page = 0;
  if (page >= totalPages) page = totalPages - 1;

  const slice = filtered.slice(page * DAB_PAGE_SIZE, (page + 1) * DAB_PAGE_SIZE);
  const rows = [];
  for (let i = 0; i < slice.length; i += 2) {
    const row = [];
    for (let j = i; j < Math.min(i + 2, slice.length); j++) {
      const a = slice[j];
      row.push({ text: `📷 ${a.design} (${a.shadeCount})`, callback_data: `dab:view:${a.design.slice(0, 30)}` });
    }
    rows.push(row);
  }

  const nav = [];
  if (page > 0)              nav.push({ text: '⬅️ Prev', callback_data: `dab:pg:${page - 1}` });
  if (page < totalPages - 1) nav.push({ text: 'Next ➡️', callback_data: `dab:pg:${page + 1}` });
  if (nav.length) rows.push(nav);

  const types = [...new Set(actives.map((a) => (a.productType || 'fabric').toLowerCase()))].sort();
  if (types.length > 1) {
    const filterRow = [];
    for (const t of types.slice(0, 4)) {
      const active = session && session.filter === t;
      filterRow.push({ text: `${active ? '✓ ' : ''}${t.charAt(0).toUpperCase() + t.slice(1)}`, callback_data: `dab:filter:${t.slice(0, 20)}` });
    }
    rows.push(filterRow);
    if (session && session.filter) {
      rows.push([{ text: '✖ Clear filter', callback_data: 'dab:filter:__clear__' }]);
    }
  }

  const filterLabel = session && session.filter ? ` (${session.filter})` : '';
  const header = `📖 *Browse Catalog*${filterLabel}\n\n` +
    `${filtered.length} design${filtered.length === 1 ? '' : 's'} with photos — page ${page + 1}/${totalPages}\n\n` +
    `Tap a design to view its photo and shades.`;

  // Try to edit the current message. If we can't (e.g. it was a photo
  // that got deleted), delete it and send a fresh text message.
  let sent;
  if (messageId) {
    try {
      sent = await bot.editMessageText(header, {
        chat_id: chatId, message_id: messageId,
        parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows },
      });
    } catch (_) {
      await bot.deleteMessage(chatId, messageId).catch(() => {});
      sent = await bot.sendMessage(chatId, header,
        { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
    }
  } else {
    sent = await bot.sendMessage(chatId, header,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  }
  if (session && sent && sent.message_id) {
    session.flowMessageId = sent.message_id;
    sessionStore.set(userId, session);
  }
}

async function showCatalogBrowseDetail(bot, chatId, userId, design, callerMessageId) {
  const session = sessionStore.get(userId);
  const row = await designAssetsRepo.findActive(design);
  if (!row) {
    await bot.sendMessage(chatId, `⚠️ No active photo for *${design}*.`, { parse_mode: 'Markdown' });
    return;
  }

  // Delete the text picker message so we replace it with the photo.
  if (callerMessageId) {
    await bot.deleteMessage(chatId, callerMessageId).catch(() => {});
  }

  const shadesText = formatShadesPreview(row.shades || []);
  const caption = `📖 *${row.design}* — ${row.productType || 'fabric'}\n` +
    `Shades (${row.shadeCount}): ${shadesText}`;

  // SHR-1 — tracked share link (same 30-char design cap as dab:view).
  const kb = { inline_keyboard: [
    [{ text: '📤 Share', callback_data: `shr:d:${row.design.slice(0, 30)}` }],
    [{ text: '◀️ Back to catalog', callback_data: 'dab:back' }],
  ] };

  const photoSrc = row.telegramFileId
    || (row.labeledDriveFileId ? `https://drive.google.com/uc?export=download&id=${row.labeledDriveFileId}` : '');
  if (photoSrc) {
    try {
      const sent = await bot.sendPhoto(chatId, photoSrc, { caption, parse_mode: 'Markdown', reply_markup: kb });
      if (session && sent) {
        session.flowMessageId = sent.message_id;
        sessionStore.set(userId, session);
      }
      if (!row.telegramFileId && sent && sent.photo && sent.photo.length) {
        designAssetsService.cacheTelegramFileId(row.rowIndex, sent.photo[sent.photo.length - 1].file_id).catch(() => {});
      }
      return;
    } catch (e) {
      logger.warn(`showCatalogBrowseDetail sendPhoto failed: ${e.message}`);
    }
  }
  const sent = await bot.sendMessage(chatId, caption, { parse_mode: 'Markdown', reply_markup: kb });
  if (session && sent) {
    session.flowMessageId = sent.message_id;
    sessionStore.set(userId, session);
  }
}

/* ─── SEARCH DESIGN PHOTO ─── */

async function startSearchDesignPhoto(bot, chatId, userId, messageId) {
  const prev = sessionStore.get(userId);
  // Clean up the current flow message (could be a photo or result text).
  if (prev && prev.flowMessageId && prev.flowMessageId !== messageId) {
    await bot.deleteMessage(chatId, prev.flowMessageId).catch(() => {});
  }
  sessionStore.clear(userId);
  sessionStore.set(userId, { type: 'catalog_search_flow', step: 'awaiting_query' });

  let actives = [];
  try { actives = await designAssetsRepo.list('active'); } catch (_) {}
  const rows = [];
  if (actives.length) {
    const recent = actives
      .filter((a) => a.uploadedAt)
      .sort((a, b) => (b.uploadedAt || '').localeCompare(a.uploadedAt || ''))
      .slice(0, 6);
    if (recent.length) {
      const btnRow = [];
      for (const a of recent) {
        btnRow.push({ text: `📷 ${a.design}`, callback_data: `das:pick:${a.design.slice(0, 30)}` });
        if (btnRow.length === 3) { rows.push([...btnRow]); btnRow.length = 0; }
      }
      if (btnRow.length) rows.push(btnRow);
    }
  }
  rows.push([{ text: '❌ Cancel', callback_data: 'das:cancel' }]);

  const text = `🔎 *Search Design Photo*\n\n` +
    `Type a design number to look up its photo and shade info.\n` +
    (actives.length ? `\nOr tap a recently added design:` : '');
  const sent = await editOrSend(bot, chatId, messageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  if (sent && sent.message_id) {
    const s = sessionStore.get(userId);
    if (s) { s.flowMessageId = sent.message_id; sessionStore.set(userId, s); }
  }
}

async function handleCatalogSearchTextStep(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'catalog_search_flow') return false;

  if (text.toLowerCase() === 'cancel') {
    if (session.flowMessageId) {
      await bot.deleteMessage(chatId, session.flowMessageId).catch(() => {});
    }
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '❌ Search cancelled.');
    return true;
  }

  const query = text.trim().toUpperCase();
  if (!query) {
    await bot.sendMessage(chatId, '⚠️ Please type a design number.');
    return true;
  }

  // showCatalogSearchResult will delete the flow message (prompt) and
  // send the result as a replacement.
  await showCatalogSearchResult(bot, chatId, userId, query);
  return true;
}

async function showCatalogSearchResult(bot, chatId, userId, query) {
  const session = sessionStore.get(userId);

  // Delete the previous flow message (prompt or prior result) to keep one active message.
  if (session && session.flowMessageId) {
    await bot.deleteMessage(chatId, session.flowMessageId).catch(() => {});
    session.flowMessageId = null;
    sessionStore.set(userId, session);
  }

  let allActive = [];
  try { allActive = await designAssetsRepo.list('active'); } catch (_) {}

  const exact = allActive.find((a) => a.design.toUpperCase() === query);
  const partials = exact
    ? []
    : allActive.filter((a) => a.design.toUpperCase().includes(query)).slice(0, 8);

  if (exact) {
    const shadesText = formatShadesPreview(exact.shades || []);
    const caption = `🔎 *${exact.design}* — ${exact.productType || 'fabric'}\n` +
      `Shades (${exact.shadeCount}): ${shadesText}`;
    const kb = { inline_keyboard: [
      [{ text: '🔎 Search another', callback_data: 'das:again' }],
    ] };
    const photoSrc = exact.telegramFileId
      || (exact.labeledDriveFileId ? `https://drive.google.com/uc?export=download&id=${exact.labeledDriveFileId}` : '');
    if (photoSrc) {
      try {
        const sent = await bot.sendPhoto(chatId, photoSrc, { caption, parse_mode: 'Markdown', reply_markup: kb });
        if (session && sent) { session.flowMessageId = sent.message_id; sessionStore.set(userId, session); }
        if (!exact.telegramFileId && sent && sent.photo && sent.photo.length) {
          designAssetsService.cacheTelegramFileId(exact.rowIndex, sent.photo[sent.photo.length - 1].file_id).catch(() => {});
        }
        return;
      } catch (e) {
        logger.warn(`showCatalogSearchResult sendPhoto failed: ${e.message}`);
      }
    }
    const sent = await bot.sendMessage(chatId, caption, { parse_mode: 'Markdown', reply_markup: kb });
    if (session && sent) { session.flowMessageId = sent.message_id; sessionStore.set(userId, session); }
    return;
  }

  if (partials.length) {
    const rows = [];
    for (let i = 0; i < partials.length; i += 2) {
      const row = [];
      for (let j = i; j < Math.min(i + 2, partials.length); j++) {
        row.push({ text: `📷 ${partials[j].design}`, callback_data: `das:pick:${partials[j].design.slice(0, 30)}` });
      }
      rows.push(row);
    }
    rows.push([{ text: '🔎 Search another', callback_data: 'das:again' }]);
    const sent = await bot.sendMessage(chatId,
      `🔎 No exact match for *${query}*, but found ${partials.length} similar:\n\nTap one to view its photo.`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
    if (session && sent) { session.flowMessageId = sent.message_id; sessionStore.set(userId, session); }
    return;
  }

  const sent = await bot.sendMessage(chatId,
    `🔎 No design photo found for *${query}*.\n\nMake sure the design has an approved photo in the catalog.`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
      [{ text: '🔎 Search another', callback_data: 'das:again' }],
    ] } });
  if (session && sent) { session.flowMessageId = sent.message_id; sessionStore.set(userId, session); }
}

/* ─── CATALOG STATS ─── */

async function showCatalogStats(bot, chatId, userId, messageId) {
  let all = [];
  try { all = await designAssetsRepo.getAll(); } catch (_) {}

  const active   = all.filter((r) => r.status === 'active');
  const pending  = all.filter((r) => r.status === 'pending');
  const replaced = all.filter((r) => r.status === 'replaced');
  const inactive = all.filter((r) => r.status === 'inactive');

  const byType = {};
  for (const a of active) {
    const t = (a.productType || 'fabric').toLowerCase();
    byType[t] = (byType[t] || 0) + 1;
  }
  const typeLines = Object.entries(byType)
    .sort((a, b) => b[1] - a[1])
    .map(([t, c]) => `  • ${t.charAt(0).toUpperCase() + t.slice(1)}: *${c}*`)
    .join('\n') || '  _(none)_';

  let totalShades = 0;
  let maxShades = { design: '—', count: 0 };
  for (const a of active) {
    totalShades += a.shadeCount || 0;
    if ((a.shadeCount || 0) > maxShades.count) {
      maxShades = { design: a.design, count: a.shadeCount };
    }
  }
  const avgShades = active.length ? (totalShades / active.length).toFixed(1) : '0';

  let inventoryDesigns = 0;
  try {
    const raw = await inventoryRepository.getDistinctDesigns();
    inventoryDesigns = [...new Set(raw.map((d) => (d.design || '').trim().toUpperCase()).filter(Boolean))].length;
  } catch (_) {}
  const coverage = inventoryDesigns > 0
    ? `${Math.round((active.length / inventoryDesigns) * 100)}% (${active.length}/${inventoryDesigns} designs)`
    : `${active.length} designs photographed`;

  const recentUploads = active
    .filter((a) => a.uploadedAt)
    .sort((a, b) => (b.uploadedAt || '').localeCompare(a.uploadedAt || ''))
    .slice(0, 5)
    .map((a) => `  • ${a.design} — ${fmtDate(a.uploadedAt) || a.uploadedAt}`)
    .join('\n') || '  _(none)_';

  const text = `📊 *Catalog Statistics*\n\n` +
    `*Status breakdown*\n` +
    `  ✅ Active: *${active.length}*\n` +
    `  ⏳ Pending: *${pending.length}*\n` +
    `  🔄 Replaced: *${replaced.length}*\n` +
    `  🗑️ Inactive: *${inactive.length}*\n\n` +
    `*By product type*\n${typeLines}\n\n` +
    `*Coverage*: ${coverage}\n\n` +
    `*Shade stats*\n` +
    `  Total shades across catalog: *${totalShades}*\n` +
    `  Average per design: *${avgShades}*\n` +
    `  Most shades: *${maxShades.design}* (${maxShades.count})\n\n` +
    `*Recently added*\n${recentUploads}`;

  const rows = [
    [{ text: '📖 Browse Catalog',       callback_data: 'dat:browse' }],
    [{ text: '🔎 Search Design Photo',  callback_data: 'dat:search' }],
    [{ text: '🔄 Refresh',              callback_data: 'dat:refresh' }],
  ];

  await editOrSend(bot, chatId, messageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/* ─── MANAGE FLOW PAGINATION ─── */

const DAM_PAGE_SIZE = 10;

async function showManageDesignPhotosPage(bot, chatId, userId, page, messageId) {
  if (!config.access.adminIds.includes(userId)) {
    await bot.sendMessage(chatId, 'Admin only.');
    return;
  }
  let actives = [];
  try { actives = await designAssetsRepo.list('active'); } catch (_) {}
  let pending = [];
  try { pending = await designAssetsRepo.list('pending'); } catch (_) {}

  if (!actives.length && !pending.length) {
    await editOrSend(bot, chatId, messageId,
      '🖼️ *Manage Product Photos*\n\n_No photos uploaded yet._',
      { parse_mode: 'Markdown' });
    return;
  }

  actives.sort((a, b) => a.design.localeCompare(b.design, undefined, { numeric: true }));
  const totalPages = Math.max(1, Math.ceil(actives.length / DAM_PAGE_SIZE));
  if (page < 0) page = 0;
  if (page >= totalPages) page = totalPages - 1;

  const slice = actives.slice(page * DAM_PAGE_SIZE, (page + 1) * DAM_PAGE_SIZE);
  const rows = [];
  for (const a of slice) {
    rows.push([{ text: `📷 ${a.design} — ${a.shadeCount} shades`, callback_data: `dam:view:${String(a.design).slice(0, 30)}` }]);
  }
  if (pending.length) {
    rows.push([{ text: `⏳ ${pending.length} pending approval`, callback_data: 'dam:noop' }]);
  }

  const nav = [];
  if (page > 0)              nav.push({ text: '⬅️ Prev', callback_data: `dam:pg:${page - 1}` });
  if (page < totalPages - 1) nav.push({ text: 'Next ➡️', callback_data: `dam:pg:${page + 1}` });
  if (nav.length) rows.push(nav);

  rows.push([{ text: '🔎 Search', callback_data: 'dam:search' }]);

  const msgText = `🖼️ *Manage Product Photos*\n\nActive: *${actives.length}* • Pending: *${pending.length}* — page ${page + 1}/${totalPages}\n\nTap a design to view, replace, or deactivate.`;
  const msgOpts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };

  // Try editMessageText first; if it fails (e.g. message was a photo),
  // delete the old message and send a fresh one.
  if (messageId) {
    try {
      await bot.editMessageText(msgText, { chat_id: chatId, message_id: messageId, ...msgOpts });
      return;
    } catch (_) {
      await bot.deleteMessage(chatId, messageId).catch(() => {});
    }
  }
  await bot.sendMessage(chatId, msgText, msgOpts);
}

/* ─── CALLBACK HANDLER for Browse / Search / Stats ─── */

async function handleCatalogBrowseSearchCallback(bot, callbackQuery) {
  const data = callbackQuery.data || '';
  const uid = String(callbackQuery.from.id);
  const chatId = callbackQuery.message.chat.id;
  const messageId = callbackQuery.message.message_id;

  /* DAB — browse catalog */
  if (data === 'dab:back') {
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    const page = (session && session.type === 'catalog_browse') ? (session.page || 0) : 0;
    // Delete the photo message and re-render the text list in its place.
    await bot.deleteMessage(chatId, messageId).catch(() => {});
    await showCatalogBrowsePage(bot, chatId, uid, page, null);
    return true;
  }
  if (data.startsWith('dab:pg:')) {
    const page = parseInt(data.slice('dab:pg:'.length), 10) || 0;
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid);
    if (session && session.type === 'catalog_browse') {
      session.page = page;
      sessionStore.set(uid, session);
    }
    await showCatalogBrowsePage(bot, chatId, uid, page, messageId);
    return true;
  }
  if (data.startsWith('dab:view:')) {
    const design = data.slice('dab:view:'.length);
    await bot.answerCallbackQuery(callbackQuery.id);
    await showCatalogBrowseDetail(bot, chatId, uid, design, messageId);
    return true;
  }
  if (data.startsWith('dab:filter:')) {
    const filter = data.slice('dab:filter:'.length);
    await bot.answerCallbackQuery(callbackQuery.id);
    const session = sessionStore.get(uid) || { type: 'catalog_browse', page: 0 };
    session.filter = filter === '__clear__' ? null : filter;
    session.page = 0;
    sessionStore.set(uid, session);
    await showCatalogBrowsePage(bot, chatId, uid, 0, messageId);
    return true;
  }

  /* DAS — search design photo */
  if (data === 'das:cancel') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled' });
    // Delete the message the cancel button is on.
    await bot.deleteMessage(chatId, messageId).catch(() => {});
    sessionStore.clear(uid);
    return true;
  }
  if (data === 'das:again') {
    await bot.answerCallbackQuery(callbackQuery.id);
    // Delete the current result message, then re-show the search prompt.
    await bot.deleteMessage(chatId, messageId).catch(() => {});
    const session = sessionStore.get(uid);
    if (session) { session.flowMessageId = null; sessionStore.set(uid, session); }
    await startSearchDesignPhoto(bot, chatId, uid, null);
    return true;
  }
  if (data.startsWith('das:pick:')) {
    const design = data.slice('das:pick:'.length);
    await bot.answerCallbackQuery(callbackQuery.id);
    // flowMessageId points at the message this button is on — showCatalogSearchResult
    // will delete it before sending the result.
    const session = sessionStore.get(uid);
    if (session) { session.flowMessageId = messageId; sessionStore.set(uid, session); }
    await showCatalogSearchResult(bot, chatId, uid, design.toUpperCase());
    return true;
  }

  /* DAT — catalog stats quick links */
  if (data === 'dat:refresh') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Refreshing…' });
    designAssetsRepo.invalidateCache();
    await showCatalogStats(bot, chatId, uid, messageId);
    return true;
  }
  if (data === 'dat:browse') {
    await bot.answerCallbackQuery(callbackQuery.id);
    await startBrowseCatalog(bot, chatId, uid, messageId);
    return true;
  }
  if (data === 'dat:search') {
    await bot.answerCallbackQuery(callbackQuery.id);
    await startSearchDesignPhoto(bot, chatId, uid, messageId);
    return true;
  }

  return false;
}

module.exports = {
  handleMessage,
  handleCallbackQuery,
  handleFileMessage,
  _internals: { canSeeContainerValues }, // FIN-V2 test seam
  handleLocationMessage,
  // Exposed for cross-module flow resumption (e.g. approval events).
  showSampleQuantityPicker,
  showSampleCustomerPicker,
  showHeldFlowCustomerPicker, // CON-2 — a paused flow returned to its picker
  startDesignAssetUploadFlow, // PWK-1 — a Photo Work chip opens the upload door at its design
};
