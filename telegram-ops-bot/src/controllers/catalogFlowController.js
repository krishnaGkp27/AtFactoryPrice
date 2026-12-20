'use strict';

const crypto = require('crypto');
const sessionStore = require('../utils/sessionStore');
const catalogStockRepo = require('../repositories/catalogStockRepository');
const catalogLedgerRepo = require('../repositories/catalogLedgerRepository');
const marketersRepo = require('../repositories/marketersRepository');
const customersRepo = require('../repositories/customersRepository');
const inventoryRepo = require('../repositories/inventoryRepository');
const auditLogRepo = require('../repositories/auditLogRepository');
const usersRepo = require('../repositories/usersRepository');
const { notifyAdminsApprovalRequest } = require('../events/approvalEvents');
const driveClient = require('../repositories/driveClient');
const { downloadTelegramFile } = require('../utils/telegramFiles');
const fmtDate = require('../utils/formatDate');
const config = require('../config');
const logger = require('../utils/logger');
const { editOrSend, safeDelete, cbSafe } = require('../utils/telegramUI');
const catalogueHoldingsView = require('../flows/catalogueHoldingsView');
const { withCatalogueLock } = require('../services/catalogueLock');
const { rowsOf, rowNumbers, doubledText, MAKE_ONE, norm: keyNorm, keyOf, placeKeyOf, loadOf, rowsAtPlace } = require('../utils/catalogueKey');
const catalogueLoad = require('../utils/catalogueLoad');
const { loadLabels } = require('../services/catalogueHoldings');
const { buildCatalogueMoveCard } = require('../services/approvalCards');
const { mdEscape } = require('../utils/flowKit');
const sheetsClient = require('../repositories/sheetsClient');
// WH-R1 — the removed-warehouse mark (required at call time).
const whReg = () => require('../services/warehouseRegistry');

const DESIGNS_PER_PAGE = 12;
const FLOW_TTL_MS = 10 * 60 * 1000;

/* ── Helpers ─────────────────────────────────────────────────────── */

async function getDisplayName(userId) {
  try {
    const u = await usersRepo.findByUserId(userId);
    return (u && u.name) || String(userId);
  } catch (_) {
    return String(userId);
  }
}

function saveSession(userId, data) {
  sessionStore.set(userId, { ...data, ttlMs: FLOW_TTL_MS });
}

function trackMsg(session, msg) {
  if (msg && msg.message_id) session.flowMessageId = msg.message_id;
}

/** A short fingerprint of a text (hex): fits a button, names one thing. */
const fingerprint = (s, n) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, n);

/**
 * CAT-L1 — the load a hand-out is taken from, as the breadcrumb and the
 * confirm card name it, or '' when nothing need be said: with one load and
 * that load earlier stock, the screens read as they always did.
 */
function sessionLoadLabel(session) {
  if (session.load === undefined || session.load === null) return '';
  const named = !!catalogueLoad.text(session.load);
  if (!named && !session.loadAsked) return '';
  return session.loadLabel || catalogueLoad.label(session.load);
}

function buildBreadcrumb(session, recipientLabel) {
  const lines = [];
  if (session.warehouse) lines.push(`✓ Warehouse: ${session.warehouse}`);
  if (session.design) lines.push(`✓ Design: ${session.design}`);
  if (session.catalogSize) lines.push(`✓ Size: ${session.catalogSize}`);
  const load = sessionLoadLabel(session);
  if (load) lines.push(`✓ Load: ${mdEscape(load)}`);
  if (session.quantity != null) lines.push(`✓ Quantity: ${session.quantity}`);
  if (session.recipientName) lines.push(`✓ ${recipientLabel || 'Recipient'}: ${session.recipientName}`);
  return lines.length ? lines.join('\n') + '\n\n' : '';
}

/* ═══════════════════════════════════════════════════════════════════
   FLOW 1 — REGISTER MARKETER  (prefix mkr:)
   ═══════════════════════════════════════════════════════════════════ */

async function startRegisterMarketerFlow(bot, chatId, userId, messageId) {
  const session = { type: 'marketer_reg_flow', step: 'name', flowMessageId: null };
  const text = '📝 *Register New Marketer*\n\nEnter the marketer\'s full name:';
  const kb = { inline_keyboard: [[{ text: '❌ Cancel', callback_data: 'mkr:cancel' }]] };
  const msg = await editOrSend(bot, chatId, messageId, text, { parse_mode: 'Markdown', reply_markup: kb });
  trackMsg(session, msg);
  saveSession(userId, session);
}

async function renderMkrStep(bot, chatId, userId, session) {
  await cleanupReviewPhotos(bot, chatId, session);
  const { step } = session;
  let text, kb;

  if (step === 'name') {
    text = '📝 *Register New Marketer*\n\nEnter the marketer\'s full name:';
    kb = { inline_keyboard: [[{ text: '❌ Cancel', callback_data: 'mkr:cancel' }]] };
  } else if (step === 'phone') {
    text = `📝 *Register New Marketer*\n✓ Name: ${session.marketerName}\n\nEnter phone number:`;
    kb = { inline_keyboard: [
      [{ text: '⏭ Skip', callback_data: 'mkr:skip_phone' }],
      [{ text: '◀️ Back', callback_data: 'mkr:back:name' }, { text: '❌ Cancel', callback_data: 'mkr:cancel' }],
    ] };
  } else if (step === 'area') {
    text = `📝 *Register New Marketer*\n✓ Name: ${session.marketerName}\n✓ Phone: ${session.marketerPhone || '—'}\n\nEnter area/location:`;
    kb = { inline_keyboard: [
      [{ text: '⏭ Skip', callback_data: 'mkr:skip_area' }],
      [{ text: '◀️ Back', callback_data: 'mkr:back:phone' }, { text: '❌ Cancel', callback_data: 'mkr:cancel' }],
    ] };
  } else if (step === 'person_photo') {
    // MKR-3 (owner, 27-Aug-2026) — photos are OPTIONAL, like phone and
    // area: in the field the marketer is often registered before anyone
    // has a picture of them. Skip leaves the columns empty; approval and
    // linking are unaffected.
    text = `📝 *Register New Marketer*\n✓ Name: ${session.marketerName}\n✓ Phone: ${session.marketerPhone || '—'}\n✓ Area: ${session.marketerArea || '—'}\n\n📸 Send a photo of the marketer (or Skip):`;
    kb = { inline_keyboard: [
      [{ text: '⏭ Skip', callback_data: 'mkr:skip_person' }],
      [{ text: '◀️ Back', callback_data: 'mkr:back:area' }, { text: '❌ Cancel', callback_data: 'mkr:cancel' }],
    ] };
  } else if (step === 'catalog_photo') {
    text = `📝 *Register New Marketer*\n✓ Name: ${session.marketerName}\n✓ Phone: ${session.marketerPhone || '—'}\n✓ Area: ${session.marketerArea || '—'}\n✓ Person photo: ${session.personPhotoFileId ? '✅' : '—'}\n\n📸 Send a photo of the catalogs (or Skip):`;
    kb = { inline_keyboard: [
      [{ text: '⏭ Skip', callback_data: 'mkr:skip_catalog' }],
      [{ text: '◀️ Back', callback_data: 'mkr:back:person_photo' }, { text: '❌ Cancel', callback_data: 'mkr:cancel' }],
    ] };
  } else { return; }

  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
  trackMsg(session, msg);
  saveSession(userId, session);
}

async function renderMkrReview(bot, chatId, userId, session) {
  await safeDelete(bot, chatId, session.flowMessageId);
  await cleanupReviewPhotos(bot, chatId, session);

  const photoMsgIds = [];
  if (session.personPhotoFileId) {
    try { const m = await bot.sendPhoto(chatId, session.personPhotoFileId, { caption: '👤 Marketer photo' }); photoMsgIds.push(m.message_id); } catch (_) { /* ignore */ }
  }
  if (session.catalogPhotoFileId) {
    try { const m = await bot.sendPhoto(chatId, session.catalogPhotoFileId, { caption: '📚 Catalog photo' }); photoMsgIds.push(m.message_id); } catch (_) { /* ignore */ }
  }
  session.reviewPhotoMsgIds = photoMsgIds;

  const text = '📋 *Marketer Registration — Review*\n\n' +
    `👤 Name: *${session.marketerName}*\n` +
    `📞 Phone: ${session.marketerPhone || '—'}\n` +
    `📍 Area: ${session.marketerArea || '—'}\n` +
    `📸 Person photo: ${session.personPhotoFileId ? '✅' : '— (skipped)'}\n` +
    `📸 Catalog photo: ${session.catalogPhotoFileId ? '✅' : '— (skipped)'}\n\nReview and submit:`;
  const kb = { inline_keyboard: [
    [{ text: '✅ Submit for Approval', callback_data: 'mkr:submit' }],
    [{ text: '✏️ Edit Name', callback_data: 'mkr:edit_name' },
      { text: session.personPhotoFileId ? '📸 Retake Person' : '📸 Add Person photo', callback_data: 'mkr:retake_person' }],
    [{ text: session.catalogPhotoFileId ? '📸 Retake Catalog' : '📸 Add Catalog photo', callback_data: 'mkr:retake_catalog' },
      { text: '❌ Cancel', callback_data: 'mkr:cancel' }],
  ] };
  const msg = await bot.sendMessage(chatId, text, { parse_mode: 'Markdown', reply_markup: kb });
  trackMsg(session, msg);
  session.step = 'review';
  saveSession(userId, session);
}

async function submitMarketer(bot, chatId, userId, session) {
  const requestId = crypto.randomUUID();
  const displayName = await getDisplayName(userId);

  const marketerData = {
    name: session.marketerName, phone: session.marketerPhone || '',
    area: session.marketerArea || '', person_photo_file_id: session.personPhotoFileId || '',
    catalog_photo_file_id: session.catalogPhotoFileId || '', status: 'pending',
    approval_request_id: requestId,
  };
  const created = await marketersRepo.append(marketerData);

  let personDriveId = '', catalogDriveId = '';
  if (session.personPhotoFileId) {
    try {
      const f = await downloadTelegramFile(bot, session.personPhotoFileId);
      const dr = await driveClient.uploadFile(f.buffer, `marketer_${session.marketerName}_person.${f.ext}`, f.mimeType);
      personDriveId = dr.fileId;
    } catch (e) { logger.warn('Drive upload (person) failed:', e.message); }
  }
  if (session.catalogPhotoFileId) {
    try {
      const f = await downloadTelegramFile(bot, session.catalogPhotoFileId);
      const dr = await driveClient.uploadFile(f.buffer, `marketer_${session.marketerName}_catalog.${f.ext}`, f.mimeType);
      catalogDriveId = dr.fileId;
    } catch (e) { logger.warn('Drive upload (catalog) failed:', e.message); }
  }

  const actionJSON = {
    action: 'register_marketer', marketerId: created.marketer_id,
    name: session.marketerName, phone: session.marketerPhone || '',
    area: session.marketerArea || '', personPhotoFileId: session.personPhotoFileId || '',
    catalogPhotoFileId: session.catalogPhotoFileId || '',
    personPhotoDriveId: personDriveId, catalogPhotoDriveId: catalogDriveId,
    requestedBy: String(userId),
  };
  if (session.parentFlow) actionJSON.parentFlow = session.parentFlow;
  // IDR-4 — raised from a Pending user's card: on approval the executor
  // also binds this Telegram account to the new marketer, so the person
  // opens the bot and 📦 My Products is already theirs.
  if (session.pendingTelegramId) actionJSON.pendingTelegramId = session.pendingTelegramId;

  // APG-1 — raised through the gate: a double tap is one request.
  const raised = await require('../services/approvalGate').raise({ requestId, fresh: true, audit: false, userId: String(userId), actionJSON, riskReason: 'New marketer registration requires approval'});
  if (!raised.created) return;

  for (const adminId of config.access.adminIds) {
    if (String(adminId) === String(userId)) continue;
    try {
      if (session.personPhotoFileId) await bot.sendPhoto(adminId, session.personPhotoFileId, { caption: `👤 ${session.marketerName} — person photo` });
      if (session.catalogPhotoFileId) await bot.sendPhoto(adminId, session.catalogPhotoFileId, { caption: `📚 ${session.marketerName} — catalog photo` });
    } catch (_) { /* ignore */ }
  }

  const summary = `Register marketer: ${session.marketerName}\nPhone: ${session.marketerPhone || '—'}\nArea: ${session.marketerArea || '—'}`
    + (session.pendingTelegramId
      ? `\nFrom Pending user ${session.pendingTelegramId} — account will be linked on approval`
      : '');
  await notifyAdminsApprovalRequest(bot, requestId, displayName, summary, 'New marketer registration requires approval', String(userId));
  await auditLogRepo.append('register_marketer_request', actionJSON, String(userId));

  await cleanupReviewPhotos(bot, chatId, session);
  await safeDelete(bot, chatId, session.flowMessageId);

  let resp = `✅ *Marketer Registration Submitted*\n\nName: *${session.marketerName}*\nRequest ID: \`${requestId}\`\n\nWaiting for admin approval.`;
  // The loan is not resumed by the bot (nothing ever read the paused flow), so the card says what to do.
  if (session.parentFlow) resp += '\n\nThe loan was not sent. Once the marketer is approved, open 📋 Loan to Marketer again.';
  await bot.sendMessage(chatId, resp, { parse_mode: 'Markdown' });
  sessionStore.clear(userId);
}

async function cleanupReviewPhotos(bot, chatId, session) {
  if (!session.reviewPhotoMsgIds) return;
  for (const mid of session.reviewPhotoMsgIds) await safeDelete(bot, chatId, mid);
  delete session.reviewPhotoMsgIds;
}

async function handleMarketerRegTextStep(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'marketer_reg_flow') return false;
  const trimmed = text.trim();
  if (!trimmed) return true;

  if (session.step === 'name') {
    session.marketerName = trimmed;
    session.step = 'phone';
    await renderMkrStep(bot, chatId, userId, session);
    return true;
  }
  if (session.step === 'phone') {
    session.marketerPhone = trimmed;
    session.step = 'area';
    await renderMkrStep(bot, chatId, userId, session);
    return true;
  }
  if (session.step === 'area') {
    session.marketerArea = trimmed;
    session.step = 'person_photo';
    await renderMkrStep(bot, chatId, userId, session);
    return true;
  }
  return false;
}

async function handleMarketerRegPhotoStep(bot, chatId, userId, msg) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'marketer_reg_flow') return false;
  const photos = msg.photo;
  if (!photos || !photos.length) return false;
  const fileId = photos[photos.length - 1].file_id;

  if (session.step === 'person_photo') {
    session.personPhotoFileId = fileId;
    session.step = 'catalog_photo';
    await renderMkrStep(bot, chatId, userId, session);
    return true;
  }
  if (session.step === 'catalog_photo') {
    session.catalogPhotoFileId = fileId;
    await renderMkrReview(bot, chatId, userId, session);
    return true;
  }
  return false;
}

async function handleMkrCallback(bot, callbackQuery) {
  const data = callbackQuery.data;
  const chatId = callbackQuery.message.chat.id;
  const userId = String(callbackQuery.from.id);

  if (data === 'mkr:cancel') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled' });
    const session = sessionStore.get(userId);
    if (session) { await cleanupReviewPhotos(bot, chatId, session); await safeDelete(bot, chatId, session.flowMessageId); }
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '❌ Marketer registration cancelled.');
    return true;
  }

  const session = sessionStore.get(userId);
  if (!session || session.type !== 'marketer_reg_flow') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired. Please start again.' });
    return true;
  }
  await bot.answerCallbackQuery(callbackQuery.id);

  if (data === 'mkr:skip_phone')    { session.marketerPhone = ''; session.step = 'area';         await renderMkrStep(bot, chatId, userId, session); return true; }
  if (data === 'mkr:skip_area')     { session.marketerArea = '';  session.step = 'person_photo';  await renderMkrStep(bot, chatId, userId, session); return true; }
  // MKR-3 — both photos skippable; Skip also clears a photo taken before
  // a Back, so what the review shows is what will be stored.
  if (data === 'mkr:skip_person')   { session.personPhotoFileId = '';  session.step = 'catalog_photo'; await renderMkrStep(bot, chatId, userId, session); return true; }
  if (data === 'mkr:skip_catalog')  { session.catalogPhotoFileId = ''; await renderMkrReview(bot, chatId, userId, session); return true; }
  if (data === 'mkr:edit_name')     { session.step = 'name';          await renderMkrStep(bot, chatId, userId, session); return true; }
  if (data === 'mkr:retake_person') { session.step = 'person_photo';  await renderMkrStep(bot, chatId, userId, session); return true; }
  if (data === 'mkr:retake_catalog'){ session.step = 'catalog_photo'; await renderMkrStep(bot, chatId, userId, session); return true; }
  if (data === 'mkr:submit')        { await submitMarketer(bot, chatId, userId, session); return true; }
  if (data.startsWith('mkr:back:')) { session.step = data.replace('mkr:back:', ''); await renderMkrStep(bot, chatId, userId, session); return true; }

  return true;
}

/* ═══════════════════════════════════════════════════════════════════
   FLOW 2 & 3 — SUPPLY / LOAN  (prefixes csf: clf:)
   ═══════════════════════════════════════════════════════════════════ */

const CATALOG_FLOWS = {
  csf: {
    prefix: 'csf', sessionType: 'catalog_supply_flow',
    recipientType: 'customer', recipientLabel: 'Customer', recipientIcon: '👤',
    action: 'catalog_supply', title: '📦 Supply Catalog',
    getRecipients: async () => { const all = await customersRepo.getAll(); return all.filter(c => (c.status || 'Active').toLowerCase() === 'active'); },
    // CUS-1 — the ➕ New Customer button is gone: creation is single-door
    // (CRM), catalog picks from existing customers only.
    recipientCbKey: 'cu',
  },
  clf: {
    prefix: 'clf', sessionType: 'catalog_loan_flow',
    recipientType: 'marketer', recipientLabel: 'Marketer', recipientIcon: '🧑‍💼',
    action: 'catalog_loan', title: '📚 Loan Catalog',
    getRecipients: () => marketersRepo.listActive(),
    recipientCbKey: 'mk', newCb: 'clf:newmkt', newLabel: '➕ Register New Marketer',
  },
};

function flowCfgFor(prefix) { return CATALOG_FLOWS[prefix] || null; }
function flowCfgForSession(session) {
  if (!session) return null;
  if (session.type === 'catalog_supply_flow') return CATALOG_FLOWS.csf;
  if (session.type === 'catalog_loan_flow') return CATALOG_FLOWS.clf;
  return null;
}

async function startSupplyCatalogFlow(bot, chatId, userId, messageId) { await startCatFlow(bot, chatId, userId, messageId, CATALOG_FLOWS.csf); }
async function startLoanCatalogFlow(bot, chatId, userId, messageId)   { await startCatFlow(bot, chatId, userId, messageId, CATALOG_FLOWS.clf); }

async function startCatFlow(bot, chatId, userId, messageId, fc) {
  const user = await usersRepo.findByUserId(userId);
  const warehouses = await whReg().pickable((user && user.warehouses) || []);
  const session = { type: fc.sessionType, step: 'warehouse', flowPrefix: fc.prefix, flowMessageId: messageId, designPage: 0 };

  if (warehouses.length === 1) {
    session.warehouse = warehouses[0];
    session.step = 'design';
    saveSession(userId, session);
    await renderDesignPicker(bot, chatId, userId, session, fc);
    return;
  }
  saveSession(userId, session);
  await renderWarehousePicker(bot, chatId, userId, session, fc);
}

async function renderWarehousePicker(bot, chatId, userId, session, fc) {
  const user = await usersRepo.findByUserId(userId);
  const heldWh = ((user && user.warehouses) || []).filter(Boolean);
  let whList = await whReg().pickable((user && user.warehouses) || []);
  if (!whList.length && heldWh.length) { // WH-R1 — every place of theirs was removed: never the whole company
    const kb = { inline_keyboard: [[{ text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]] };
    const msg = await editOrSend(bot, chatId, session.flowMessageId, `${fc.title}\n\nNo place of yours is open.\nAsk an admin to give you a store in 👥 Manage Users.`, { reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  if (!whList.length) { try { whList = await whReg().pickable(await inventoryRepo.getWarehouses()); } catch (_) { whList = []; } }
  if (!whList.length) {
    const msg = await editOrSend(bot, chatId, session.flowMessageId, '⚠️ No warehouses configured. Please contact admin.');
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  const rows = [];
  for (let i = 0; i < whList.length; i += 2) {
    const row = [{ text: `🏭 ${whList[i]}`, callback_data: cbSafe(`${fc.prefix}:wh:${whList[i]}`) }];
    if (whList[i + 1]) row.push({ text: `🏭 ${whList[i + 1]}`, callback_data: cbSafe(`${fc.prefix}:wh:${whList[i + 1]}`) });
    rows.push(row);
  }
  rows.push([{ text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]);
  const msg = await editOrSend(bot, chatId, session.flowMessageId, `${fc.title}\n\n🏭 Select warehouse:`, { reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderDesignPicker(bot, chatId, userId, session, fc) {
  const designs = await catalogStockRepo.getDesignsWithStock(session.warehouse);
  if (!designs.length) {
    const text = buildBreadcrumb(session, fc.recipientLabel) + '⚠️ No designs with stock at this warehouse.';
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: `${fc.prefix}:back:wh` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]] };
    const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  const page = session.designPage || 0;
  const totalPages = Math.ceil(designs.length / DESIGNS_PER_PAGE);
  const pageDesigns = designs.slice(page * DESIGNS_PER_PAGE, (page + 1) * DESIGNS_PER_PAGE);
  const rows = [];
  for (let i = 0; i < pageDesigns.length; i += 2) {
    const row = [];
    for (const d of [pageDesigns[i], pageDesigns[i + 1]]) {
      if (!d) continue;
      const parts = [];
      if (d.sizes.Big) parts.push(`B:${d.sizes.Big}`);
      if (d.sizes.Small) parts.push(`S:${d.sizes.Small}`);
      row.push({ text: `📋 ${d.design} (${parts.join(' ')})`, callback_data: cbSafe(`${fc.prefix}:dg:${d.design}`) });
    }
    rows.push(row);
  }
  if (totalPages > 1) {
    const nav = [];
    if (page > 0) nav.push({ text: '◀️ Prev', callback_data: `${fc.prefix}:dgpg:prev` });
    nav.push({ text: `${page + 1}/${totalPages}`, callback_data: `${fc.prefix}:noop` });
    if (page < totalPages - 1) nav.push({ text: 'Next ▶️', callback_data: `${fc.prefix}:dgpg:next` });
    rows.push(nav);
  }
  rows.push([{ text: '✏️ Type design', callback_data: `${fc.prefix}:dtype` }]);
  rows.push([{ text: '◀️ Back', callback_data: `${fc.prefix}:back:wh` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]);
  const header = buildBreadcrumb(session, fc.recipientLabel);
  const msg = await editOrSend(bot, chatId, session.flowMessageId, header + '📋 Select design:', { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderSizePicker(bot, chatId, userId, session, fc) {
  const stockRows = await catalogStockRepo.findByDesign(session.design);
  // CAT-L1 — one chip per SIZE: its number is the sum of every load at this place.
  const bySize = new Map();
  for (const r of stockRows) {
    if (keyNorm(r.warehouse) !== keyNorm(session.warehouse) || !(r.in_office_qty > 0)) continue;
    const k = keyNorm(r.catalog_size);
    if (!bySize.has(k)) bySize.set(k, { catalog_size: r.catalog_size, in_office_qty: 0 });
    bySize.get(k).in_office_qty += r.in_office_qty;
  }
  const whStock = [...bySize.values()];
  if (!whStock.length) {
    const text = buildBreadcrumb(session, fc.recipientLabel) + '⚠️ No sizes available for this design at this warehouse.';
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: `${fc.prefix}:back:design` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]] };
    const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  const rows = whStock.map(s => {
    const icon = s.catalog_size === 'Big' ? '📘' : '📗';
    return [{ text: `${icon} ${s.catalog_size} — ${s.in_office_qty} available`, callback_data: `${fc.prefix}:sz:${s.catalog_size}` }];
  });
  rows.push([{ text: '◀️ Back', callback_data: `${fc.prefix}:back:design` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]);
  const header = buildBreadcrumb(session, fc.recipientLabel);
  const msg = await editOrSend(bot, chatId, session.flowMessageId, header + '📏 Select size:', { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

/* ── CAT-L1: Which load? ─────────────────────────────────────────── */

/**
 * The loads of a design + size + place that have catalogues in the office,
 * newest first, earlier stock last. Rows of one load are added up (two rows
 * of one load are refused later, at the quantity step and at the approval).
 * @returns {Array<{load: string, inOffice: number}>}
 */
function loadsWithCopies(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const k = keyNorm(loadOf(r));
    if (!map.has(k)) map.set(k, { load: loadOf(r), inOffice: 0 });
    map.get(k).inOffice += Number(r.in_office_qty) || 0;
  }
  return [...map.values()].filter((l) => l.inOffice > 0).sort((a, b) => catalogueLoad.compare(a.load, b.load));
}

/** The 4 hex characters that tie a load chip to its design + size + place. */
const placeTag = (session) => fingerprint(placeKeyOf(session.design, session.catalogSize, session.warehouse), 4);

/**
 * The chip of one load. It carries the load's NAME (never a place in a
 * list), and the tag of the design + size + place it was drawn for, so a
 * chip of an older card can never pick a load for another size or design.
 * A name too long for a button (typed by hand in the sheet) rides as a
 * fingerprint of the name, checked against the sheet at the tap.
 */
function loadChipData(prefix, session, load) {
  const tag = placeTag(session);
  const name = catalogueLoad.text(load);
  const data = `${prefix}:ld:${tag}:${name || '-'}`;
  // A load named '-' by hand rides as its fingerprint: '-' on a chip is earlier stock.
  if (name !== '-' && Buffer.byteLength(data, 'utf8') <= 64) return data;
  return `${prefix}:lf:${tag}:${fingerprint(keyNorm(name), 8)}`;
}

const STOCK_UNREAD = '⚠️ The catalogue stock could not be read just now, so nothing was chosen. Try again in a minute.';

/** A screen of the hand-out that says one thing, with ◀️ Back to `back` and ❌ Cancel. */
async function renderCatNotice(bot, chatId, userId, session, fc, line, back) {
  const text = buildBreadcrumb(session, fc.recipientLabel) + line;
  const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: `${fc.prefix}:back:${back}` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]] };
  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
  trackMsg(session, msg); saveSession(userId, session);
}

/**
 * After the size: which load the catalogues are taken from. Two or more
 * loads with catalogues in the office at this place = the person chooses
 * (the bot never does); one = no question; none = the quantity step says
 * there is no stock.
 */
async function afterSizeChosen(bot, chatId, userId, session, fc, note) {
  // Without a place, a design and a size there is nothing to settle a load
  // for: the step that is owed is drawn (an older Back or size chip).
  if (!session.warehouse || !session.design || !session.catalogSize) {
    delete session.load; delete session.loadAsked; delete session.loadLabel;
    await settleLoadFirst(bot, chatId, userId, session, fc);
    return;
  }
  delete session.load; delete session.loadAsked; delete session.loadLabel;
  delete session.quantity; delete session.recipientName; delete session.availableQty;
  let atPlace;
  try {
    atPlace = await catalogStockRepo.findAtPlaceFresh(session.design, session.catalogSize, session.warehouse);
  } catch (_) {
    session.step = 'size';
    await renderCatNotice(bot, chatId, userId, session, fc, STOCK_UNREAD, 'size');
    return;
  }
  const loads = loadsWithCopies(atPlace);
  if (loads.length >= 2) {
    session.step = 'load'; session.loadAsked = true;
    await renderLoadPicker(bot, chatId, userId, session, fc, loads, note);
    return;
  }
  session.load = loads.length === 1 ? loads[0].load : '';
  session.step = 'quantity';
  await renderQtyPicker(bot, chatId, userId, session, fc);
}

/**
 * CAT-L1 L5 — a place or a design chosen (also from an older card) unsettles
 * everything decided under the earlier one: the size, the load, the quantity
 * and the recipient. A load settled for another design or place must never
 * ride on to this one — with it an older Submit or quantity chip raised a
 * hand-out from earlier stock of a design that has named loads, and "Which
 * load?" was never shown.
 */
function forgetBelow(session, level) {
  if (level === 'place') delete session.design;
  delete session.catalogSize;
  delete session.load; delete session.loadAsked; delete session.loadLabel;
  delete session.quantity; delete session.recipientName; delete session.availableQty;
}

/**
 * CAT-L1 L5 — no load decided yet (the load step is on screen, or a size was
 * never settled): a quantity, a recipient or a Submit from an older card
 * chooses nothing. The step that is owed is drawn instead.
 */
const loadUndecided = (session) => session.load === undefined || session.step === 'load';

/** A whole number of 1 or more. */
const validQty = (q) => Number.isInteger(q) && q > 0;

/**
 * Everything a hand-out needs, each decided on a card the person saw: the
 * place, the design, the size, the load, a quantity and a recipient.
 */
const handoutReady = (session) => !!(session.warehouse && session.design && session.catalogSize)
  && !loadUndecided(session) && validQty(session.quantity) && !!String(session.recipientName || '').trim();

/** Draws the first step that is still owed; the confirm card when none is. */
async function drawOwedStep(bot, chatId, userId, session, fc) {
  if (!session.warehouse || !session.design || !session.catalogSize || loadUndecided(session)) {
    await settleLoadFirst(bot, chatId, userId, session, fc);
    return;
  }
  if (!validQty(session.quantity)) {
    delete session.quantity; delete session.recipientName;
    session.step = 'quantity'; saveSession(userId, session);
    await renderQtyPicker(bot, chatId, userId, session, fc);
    return;
  }
  if (!String(session.recipientName || '').trim()) {
    session.step = 'recipient'; saveSession(userId, session);
    await renderRecipientPicker(bot, chatId, userId, session, fc);
    return;
  }
  await renderCatConfirm(bot, chatId, userId, session, fc);
}

async function settleLoadFirst(bot, chatId, userId, session, fc) {
  if (!session.warehouse) { session.step = 'warehouse'; saveSession(userId, session); await renderWarehousePicker(bot, chatId, userId, session, fc); return; }
  if (!session.design) { session.step = 'design'; saveSession(userId, session); await renderDesignPicker(bot, chatId, userId, session, fc); return; }
  if (!session.catalogSize) { session.step = 'size'; saveSession(userId, session); await renderSizePicker(bot, chatId, userId, session, fc); return; }
  await afterSizeChosen(bot, chatId, userId, session, fc);
  saveSession(userId, session);
}

async function renderLoadPicker(bot, chatId, userId, session, fc, loads, note) {
  const labelOf = loadLabels(loads.map((l) => l.load));
  const rows = loads.map((l) => [{ text: `🗂 ${labelOf(l.load)} · ${l.inOffice} in office`, callback_data: loadChipData(fc.prefix, session, l.load) }]);
  rows.push([{ text: '◀️ Back', callback_data: `${fc.prefix}:back:size` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]);
  const text = buildBreadcrumb(session, fc.recipientLabel)
    + (note ? `${note}\n\n` : '')
    + '🗂 Which load?\nThese catalogues came in at different times. Choose the load to take them from.';
  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

/** A tap on a load chip: `<prefix>:ld:<tag>:<name|->` or `<prefix>:lf:<tag>:<fingerprint>`. */
async function handleLoadChip(bot, chatId, userId, session, fc, data) {
  const byName = data.startsWith(`${fc.prefix}:ld:`);
  const rest = data.slice(`${fc.prefix}:ld:`.length);
  const cut = rest.indexOf(':');
  const tag = cut < 0 ? '' : rest.slice(0, cut);
  const value = cut < 0 ? '' : rest.slice(cut + 1);
  // A chip of an older card (another size, design or place, or a step
  // already passed) chooses nothing.
  if (session.step !== 'load' || !tag || tag !== placeTag(session)) {
    await bot.sendMessage(chatId, '⚠️ That button belongs to an older card. Nothing was chosen.');
    return;
  }
  let atPlace;
  try {
    atPlace = await catalogStockRepo.findAtPlaceFresh(session.design, session.catalogSize, session.warehouse);
  } catch (_) {
    await bot.sendMessage(chatId, STOCK_UNREAD);
    return;
  }
  const loads = loadsWithCopies(atPlace);
  const match = loads.find((l) => (byName
    ? (value === '-' ? !catalogueLoad.text(l.load) : (catalogueLoad.text(l.load) && catalogueLoad.sameName(l.load, value)))
    : fingerprint(keyNorm(catalogueLoad.text(l.load)), 8) === value));
  if (!match) {
    // Never another load in its place: the person chooses again.
    if (loads.length >= 2) {
      await renderLoadPicker(bot, chatId, userId, session, fc, loads, '⚠️ That load has no catalogues in the office now.');
      return;
    }
    session.step = 'size';
    await renderCatNotice(bot, chatId, userId, session, fc, '⚠️ That load has no catalogues in the office now. Nothing was chosen.', 'size');
    return;
  }
  session.load = match.load;
  session.loadLabel = loadLabels(loads.map((l) => l.load))(match.load);
  session.step = 'quantity';
  await renderQtyPicker(bot, chatId, userId, session, fc);
}

async function renderQtyPicker(bot, chatId, userId, session, fc) {
  // CAT-L1 — the limit is the number in the office of the CHOSEN load's row at this place.
  const back = session.loadAsked ? 'load' : 'size';
  const load = session.load == null ? '' : session.load;
  let held;
  try {
    held = await catalogStockRepo.findAllFresh(session.design, session.catalogSize, session.warehouse, load);
  } catch (_) {
    await renderCatNotice(bot, chatId, userId, session, fc, STOCK_UNREAD, back);
    return;
  }
  if (held.length > 1) {
    await renderCatNotice(bot, chatId, userId, session, fc,
      `⚠️ Nothing can be taken: ${doubledText(session.design, session.catalogSize, session.warehouse, held, load)}. ${MAKE_ONE}`, back);
    return;
  }
  const stock = held[0] || null;
  const available = stock ? stock.in_office_qty : 0;
  session.availableQty = available;
  if (available <= 0) {
    const text = buildBreadcrumb(session, fc.recipientLabel) + '⚠️ No stock available for this combination.';
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: `${fc.prefix}:back:${back}` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]] };
    const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  const presets = [1, 2, 3, 5].filter(n => n <= available);
  const row = presets.map(n => ({ text: `${n}`, callback_data: `${fc.prefix}:qt:${n}` }));
  row.push({ text: '✏️ Custom', callback_data: `${fc.prefix}:qt:__custom__` });
  const rows = [row, [{ text: '◀️ Back', callback_data: `${fc.prefix}:back:${back}` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]];
  const header = buildBreadcrumb(session, fc.recipientLabel);
  const msg = await editOrSend(bot, chatId, session.flowMessageId, header + `🔢 Select quantity (${available} available):`, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderRecipientPicker(bot, chatId, userId, session, fc) {
  const recipients = await fc.getRecipients();
  const allLedger = await catalogLedgerRepo.getAll();
  const withCombo = new Set(
    allLedger.filter(e => e.status === 'active'
      && e.design.toLowerCase() === (session.design || '').toLowerCase()
      && e.catalog_size.toLowerCase() === (session.catalogSize || '').toLowerCase()
      && e.recipient_type === fc.recipientType)
      .map(e => e.recipient_name.toLowerCase()),
  );
  const rows = [];
  for (let i = 0; i < recipients.length; i += 2) {
    const row = [];
    for (const r of [recipients[i], recipients[i + 1]]) {
      if (!r) continue;
      const has = withCombo.has(r.name.toLowerCase());
      row.push({ text: `${fc.recipientIcon} ${has ? '✓ ' : ''}${r.name}`, callback_data: cbSafe(`${fc.prefix}:${fc.recipientCbKey}:${r.name}`) });
    }
    rows.push(row);
  }
  // FIX-CATSUPPLY (05-Dec-2026) — only a flow that has a ➕ door draws one.
  // Supply Catalog lost its button at CUS-1 and the row was still pushed with
  // no text: Telegram refuses a button without text (400), so the customer
  // picker never appeared and the door stopped at the quantity step.
  if (fc.newCb && fc.newLabel) rows.push([{ text: fc.newLabel, callback_data: fc.newCb }]);
  rows.push([{ text: '◀️ Back', callback_data: `${fc.prefix}:back:qty` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }]);
  const header = buildBreadcrumb(session, fc.recipientLabel);
  const msg = await editOrSend(bot, chatId, session.flowMessageId, header + `${fc.recipientIcon} Select ${fc.recipientLabel.toLowerCase()}:`, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderCatConfirm(bot, chatId, userId, session, fc) {
  const sizeIcon = session.catalogSize === 'Big' ? '📘' : '📗';
  const text = `📋 *${fc.title} — Confirm*\n\n` +
    `🏭 Warehouse: *${session.warehouse}*\n` +
    `📋 Design: *${session.design}*\n` +
    `${sizeIcon} Size: *${session.catalogSize}*\n` +
    (sessionLoadLabel(session) ? `🗂 Load: ${mdEscape(sessionLoadLabel(session))}\n` : '') +
    `🔢 Quantity: *${session.quantity}*\n` +
    `${fc.recipientIcon} ${fc.recipientLabel}: *${session.recipientName}*`;
  const kb = { inline_keyboard: [
    [{ text: '✅ Submit for Approval', callback_data: `${fc.prefix}:submit` }],
    [{ text: '◀️ Back', callback_data: `${fc.prefix}:back:customer` }, { text: '❌ Cancel', callback_data: `${fc.prefix}:cancel` }],
  ] };
  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
  trackMsg(session, msg); session.step = 'confirm'; saveSession(userId, session);
}

async function submitCatFlow(bot, chatId, userId, session, fc) {
  if (session.step !== 'confirm' || !handoutReady(session)) {
    // CAT-L1 L5 — the backstop: a hand-out is sent only from the confirm card,
    // with the place, design, size, load, quantity and recipient all decided.
    // Never from a load the person was not shown, never with no quantity or
    // no recipient (an older card's Submit used to raise such a request, and
    // its approval moved one catalogue to nobody).
    await bot.sendMessage(chatId, `⚠️ That card is an older one. Nothing was sent.${loadUndecided(session) ? '\nChoose the load again.' : ''}`);
    await drawOwedStep(bot, chatId, userId, session, fc);
    return;
  }
  const requestId = crypto.randomUUID();
  const displayName = await getDisplayName(userId);
  const actionJSON = {
    action: fc.action, warehouse: session.warehouse, design: session.design,
    catalogSize: session.catalogSize, quantity: session.quantity,
    recipientType: fc.recipientType, recipientName: session.recipientName,
    // CAT-L1 — the load the catalogues are taken from ('' = earlier stock).
    // Always present: a request without it was raised before loads.
    load: session.load == null ? '' : String(session.load),
    requestedBy: String(userId), date: new Date().toISOString().split('T')[0],
  };
  // APG-1 — raised through the gate: a double tap is one request.
  const raised = await require('../services/approvalGate').raise({ requestId, fresh: true, audit: false, userId: String(userId), actionJSON, riskReason: `${fc.action} requires approval`});
  if (!raised.created) return;
  const sizeIcon = session.catalogSize === 'Big' ? '📘' : '📗';
  // CAT-L1 — the admins read the card 🛂 Approvals and the reminder rebuild: size, quantity, recipient, load.
  const summary = buildCatalogueMoveCard(actionJSON);
  await notifyAdminsApprovalRequest(bot, requestId, displayName, summary, `${fc.action} requires approval`, String(userId));
  await auditLogRepo.append(`${fc.action}_request`, actionJSON, String(userId));
  await safeDelete(bot, chatId, session.flowMessageId);
  const label = fc.prefix === 'csf' ? 'Supply' : 'Loan';
  const loadLine = sessionLoadLabel(session) ? `\n🗂 Load: ${mdEscape(sessionLoadLabel(session))}` : '';
  const text = `✅ *${label} Request Submitted*\n\n📋 ${session.design} ${sizeIcon} ${session.catalogSize} ×${session.quantity}${loadLine}\n${fc.recipientIcon} ${fc.recipientLabel}: ${session.recipientName}\n🏭 Warehouse: ${session.warehouse}\nRequest ID: \`${requestId}\`\n\nWaiting for admin approval.`;
  await bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
  sessionStore.clear(userId);
}

async function handleCatFlowCb(bot, callbackQuery, prefix) {
  const data = callbackQuery.data;
  const chatId = callbackQuery.message.chat.id;
  const userId = String(callbackQuery.from.id);
  const fc = flowCfgFor(prefix);
  if (!fc) return false;

  if (data === `${prefix}:cancel`) {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled' });
    const s = sessionStore.get(userId);
    if (s) await safeDelete(bot, chatId, s.flowMessageId);
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, `❌ ${fc.prefix === 'csf' ? 'Supply' : 'Loan'} flow cancelled.`);
    return true;
  }

  const session = sessionStore.get(userId);
  if (!session || session.type !== fc.sessionType) {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired. Please start again.' });
    return true;
  }
  await bot.answerCallbackQuery(callbackQuery.id);

  if (data === `${prefix}:noop`) return true;

  if (data.startsWith(`${prefix}:wh:`)) {
    session.warehouse = data.replace(`${prefix}:wh:`, '');
    if (whReg().isIn(await whReg().removedSet('lenient'), session.warehouse)) { delete session.warehouse; await renderWarehousePicker(bot, chatId, userId, session, fc); return true; }
    forgetBelow(session, 'place');
    session.step = 'design'; session.designPage = 0;
    saveSession(userId, session);
    await renderDesignPicker(bot, chatId, userId, session, fc);
    return true;
  }
  if (data.startsWith(`${prefix}:dg:`)) {
    session.design = data.replace(`${prefix}:dg:`, '');
    forgetBelow(session, 'design');
    session.step = 'size'; saveSession(userId, session);
    await renderSizePicker(bot, chatId, userId, session, fc);
    return true;
  }
  if (data === `${prefix}:dgpg:prev`) { session.designPage = Math.max(0, (session.designPage || 0) - 1); saveSession(userId, session); await renderDesignPicker(bot, chatId, userId, session, fc); return true; }
  if (data === `${prefix}:dgpg:next`) { session.designPage = (session.designPage || 0) + 1; saveSession(userId, session); await renderDesignPicker(bot, chatId, userId, session, fc); return true; }

  if (data === `${prefix}:dtype`) {
    session.step = 'design_freetext';
    const header = buildBreadcrumb(session, fc.recipientLabel);
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: `${prefix}:back:design` }, { text: '❌ Cancel', callback_data: `${prefix}:cancel` }]] };
    const msg = await editOrSend(bot, chatId, session.flowMessageId, header + '✏️ Type the design name/number:', { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }

  if (data.startsWith(`${prefix}:sz:`)) {
    // The load, the quantity and the recipient of the earlier size are dropped
    // BEFORE the first save: while the loads are being read, the stored
    // session must never hold this size with the other size's load (two taps
    // are handled at the same time, and an older Submit would have sent it).
    forgetBelow(session, 'design');
    session.catalogSize = data.replace(`${prefix}:sz:`, '');
    session.step = 'size'; saveSession(userId, session);
    await afterSizeChosen(bot, chatId, userId, session, fc);
    return true;
  }

  // CAT-L1 — Which load?
  if (data.startsWith(`${prefix}:ld:`) || data.startsWith(`${prefix}:lf:`)) {
    await handleLoadChip(bot, chatId, userId, session, fc, data);
    return true;
  }

  if (data.startsWith(`${prefix}:qt:`)) {
    if (loadUndecided(session)) { await settleLoadFirst(bot, chatId, userId, session, fc); return true; }
    const val = data.replace(`${prefix}:qt:`, '');
    if (val === '__custom__') {
      session.step = 'qty_custom';
      const header = buildBreadcrumb(session, fc.recipientLabel);
      const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: `${prefix}:back:qty` }, { text: '❌ Cancel', callback_data: `${prefix}:cancel` }]] };
      const msg = await editOrSend(bot, chatId, session.flowMessageId, header + `✏️ Enter quantity (max ${session.availableQty || '?'}):`, { parse_mode: 'Markdown', reply_markup: kb });
      trackMsg(session, msg); saveSession(userId, session);
      return true;
    }
    const picked = parseInt(val, 10);
    // An older card's chip may ask for more than this load holds, or for nothing readable.
    if (!validQty(picked) || (session.availableQty && picked > session.availableQty)) {
      delete session.quantity; session.step = 'quantity'; saveSession(userId, session);
      await renderQtyPicker(bot, chatId, userId, session, fc);
      return true;
    }
    session.quantity = picked;
    session.step = 'recipient'; saveSession(userId, session);
    await renderRecipientPicker(bot, chatId, userId, session, fc);
    return true;
  }

  if (data.startsWith(`${prefix}:${fc.recipientCbKey}:`)) {
    if (loadUndecided(session)) { await settleLoadFirst(bot, chatId, userId, session, fc); return true; }
    // A recipient chip of an older card before a quantity was chosen here.
    if (!validQty(session.quantity)) { await drawOwedStep(bot, chatId, userId, session, fc); return true; }
    session.recipientName = data.replace(`${prefix}:${fc.recipientCbKey}:`, '');
    saveSession(userId, session);
    await renderCatConfirm(bot, chatId, userId, session, fc);
    return true;
  }

  if (data === 'csf:newcust') {
    // CUS-1 — stale button on an old card.
    const msg = await editOrSend(bot, chatId, session.flowMessageId,
      '➕ New customers are added by an admin via 👥 CRM → ➕ Add Contact.\nSearch here finds every existing customer.', {});
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }

  if (data === 'clf:newmkt') {
    const parentFlow = { type: session.type, warehouse: session.warehouse, design: session.design, catalogSize: session.catalogSize, quantity: session.quantity };
    await safeDelete(bot, chatId, session.flowMessageId);
    sessionStore.clear(userId);
    const ns = { type: 'marketer_reg_flow', step: 'name', flowMessageId: null, parentFlow };
    const text = '📝 *Register New Marketer*\n\n_The loan is set aside. Once the marketer is approved, open 📋 Loan to Marketer again._\n\nEnter the marketer\'s full name:';
    const kb = { inline_keyboard: [[{ text: '❌ Cancel', callback_data: 'mkr:cancel' }]] };
    const msg = await bot.sendMessage(chatId, text, { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(ns, msg); saveSession(userId, ns);
    return true;
  }

  if (data === `${prefix}:submit`) { await submitCatFlow(bot, chatId, userId, session, fc); return true; }

  if (data.startsWith(`${prefix}:back:`)) {
    const target = data.replace(`${prefix}:back:`, '');
    if (target !== 'qty' && target !== 'customer' && target !== 'load') {
      delete session.load; delete session.loadAsked; delete session.loadLabel;
    }
    if (target === 'wh') {
      delete session.warehouse; delete session.design; delete session.catalogSize; delete session.quantity; delete session.recipientName;
      session.step = 'warehouse'; session.designPage = 0; saveSession(userId, session);
      await renderWarehousePicker(bot, chatId, userId, session, fc);
      return true;
    }
    if (target === 'design') {
      delete session.design; delete session.catalogSize; delete session.quantity; delete session.recipientName;
      session.step = 'design'; saveSession(userId, session);
      await renderDesignPicker(bot, chatId, userId, session, fc);
      return true;
    }
    if (target === 'size') {
      delete session.catalogSize; delete session.quantity; delete session.recipientName;
      session.step = 'size'; saveSession(userId, session);
      await renderSizePicker(bot, chatId, userId, session, fc);
      return true;
    }
    if (target === 'load') {
      // The loads are read again: one may have run out since.
      session.step = 'quantity'; saveSession(userId, session);
      await afterSizeChosen(bot, chatId, userId, session, fc);
      return true;
    }
    if ((target === 'qty' || target === 'customer') && loadUndecided(session)) {
      await settleLoadFirst(bot, chatId, userId, session, fc);
      return true;
    }
    if (target === 'qty') {
      delete session.quantity; delete session.recipientName;
      session.step = 'quantity'; saveSession(userId, session);
      await renderQtyPicker(bot, chatId, userId, session, fc);
      return true;
    }
    if (target === 'customer') {
      delete session.recipientName;
      session.step = 'recipient'; saveSession(userId, session);
      await renderRecipientPicker(bot, chatId, userId, session, fc);
      return true;
    }
    return true;
  }

  return true;
}

async function handleCatFlowText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session) return false;
  const fc = flowCfgForSession(session);
  if (!fc) return false;
  const trimmed = text.trim();
  if (!trimmed) return true;

  if (session.step === 'design_freetext') {
    session.design = trimmed; forgetBelow(session, 'design');
    session.step = 'size'; saveSession(userId, session);
    await renderSizePicker(bot, chatId, userId, session, fc);
    return true;
  }
  if (session.step === 'qty_custom') {
    if (loadUndecided(session)) { await settleLoadFirst(bot, chatId, userId, session, fc); return true; }
    const qty = parseInt(trimmed, 10);
    if (isNaN(qty) || qty <= 0) { await bot.sendMessage(chatId, '⚠️ Please enter a valid positive number.'); return true; }
    if (session.availableQty && qty > session.availableQty) { await bot.sendMessage(chatId, `⚠️ Maximum available is ${session.availableQty}.`); return true; }
    session.quantity = qty; session.step = 'recipient'; saveSession(userId, session);
    await renderRecipientPicker(bot, chatId, userId, session, fc);
    return true;
  }
  if (session.step === 'new_cust_name' || session.step === 'new_cust_phone') {
    // CUS-1 — creation left this flow; a stale session lands here at most once.
    session.step = 'customer';
    saveSession(userId, session);
    const msg = await editOrSend(bot, chatId, session.flowMessageId,
      '➕ New customers are added via 👥 CRM → ➕ Add Contact. Pick an existing customer:', {});
    trackMsg(session, msg);
    return true;
  }
  return false;
}

/* ═══════════════════════════════════════════════════════════════════
   FLOW 4 — RETURN CATALOG  (prefix crf:)
   ═══════════════════════════════════════════════════════════════════ */

async function startReturnCatalogFlow(bot, chatId, userId, messageId) {
  const session = { type: 'catalog_return_flow', step: 'recipient_type', flowMessageId: null, selectedItemIds: [] };
  const msg = await renderReturnTypePicker(bot, chatId, messageId);
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderReturnTypePicker(bot, chatId, messageId) {
  const text = '🔄 *Return Catalog*\n\nReturn from:';
  const kb = { inline_keyboard: [
    [{ text: '👤 From Customer', callback_data: 'crf:type:customer' }],
    [{ text: '🧑‍💼 From Marketer', callback_data: 'crf:type:marketer' }],
    [{ text: '❌ Cancel', callback_data: 'crf:cancel' }],
  ] };
  return editOrSend(bot, chatId, messageId, text, { parse_mode: 'Markdown', reply_markup: kb });
}

async function renderReturnPersonPicker(bot, chatId, userId, session) {
  const allLedger = await catalogLedgerRepo.getAll();
  const active = allLedger.filter(e => e.status === 'active' && e.recipient_type === session.returnRecipientType);
  const people = new Map();
  for (const e of active) {
    const key = e.recipient_name.toLowerCase();
    if (!people.has(key)) people.set(key, { name: e.recipient_name, count: 0 });
    people.get(key).count += e.quantity;
  }
  if (!people.size) {
    const typeLabel = session.returnRecipientType === 'customer' ? 'customers' : 'marketers';
    const text = `🔄 *Return Catalog*\n✓ Type: ${session.returnRecipientType}\n\n⚠️ No ${typeLabel} with active catalogs.`;
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'crf:back:type' }, { text: '❌ Cancel', callback_data: 'crf:cancel' }]] };
    const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  const icon = session.returnRecipientType === 'customer' ? '👤' : '🧑‍💼';
  const rows = [];
  for (const [, p] of people) rows.push([{ text: `${icon} ${p.name} (${p.count} catalogs)`, callback_data: cbSafe(`crf:person:${p.name}`) }]);
  rows.push([{ text: '◀️ Back', callback_data: 'crf:back:type' }, { text: '❌ Cancel', callback_data: 'crf:cancel' }]);
  const text = `🔄 *Return Catalog*\n✓ Type: ${session.returnRecipientType}\n\nSelect person:`;
  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderReturnItems(bot, chatId, userId, session) {
  const items = await catalogLedgerRepo.findActive(session.returnPersonName, session.returnRecipientType);
  session.availableReturnItems = items.map(e => ({
    ledgerId: e.ledger_id, design: e.design, catalogSize: e.catalog_size,
    quantity: e.quantity, warehouse: e.warehouse, dateOut: e.date_out,
    // CAT-L1 — for the cards only: the approval reads the load from the ledger row itself.
    load: loadOf(e),
  }));
  if (!items.length) {
    const text = `🔄 *Return Catalog*\n✓ Type: ${session.returnRecipientType}\n✓ Person: ${session.returnPersonName}\n\n⚠️ No active catalog entries found.`;
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'crf:back:person' }, { text: '❌ Cancel', callback_data: 'crf:cancel' }]] };
    const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  const selected = new Set(session.selectedItemIds || []);
  const labelOf = loadLabels(session.availableReturnItems.map((i) => i.load));
  const rows = session.availableReturnItems.map(item => {
    const icon = selected.has(item.ledgerId) ? '✅' : '⬜';
    const sizeIcon = item.catalogSize === 'Big' ? '📘' : '📗';
    const dateStr = item.dateOut ? ` (${fmtDate(item.dateOut)})` : '';
    // CAT-L1 — a hand-out taken from a named load says which.
    const loadStr = catalogueLoad.text(item.load) ? ` · load ${labelOf(item.load)}` : '';
    return [{ text: `${icon} ${item.design} ${sizeIcon}${item.catalogSize} ×${item.quantity}${dateStr}${loadStr}`, callback_data: cbSafe(`crf:toggle:${item.ledgerId}`) }];
  });
  if (selected.size > 0) rows.push([{ text: `✅ Return selected (${selected.size})`, callback_data: 'crf:confirm_items' }]);
  rows.push([{ text: '☑️ Select All', callback_data: 'crf:select_all' }]);
  rows.push([{ text: '◀️ Back', callback_data: 'crf:back:person' }, { text: '❌ Cancel', callback_data: 'crf:cancel' }]);
  const text = `🔄 *Return Catalog*\n✓ Type: ${session.returnRecipientType}\n✓ Person: ${session.returnPersonName}\n\nSelect items to return:`;
  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderReturnWhPicker(bot, chatId, userId, session) {
  const selectedItems = (session.availableReturnItems || []).filter(i => (session.selectedItemIds || []).includes(i.ledgerId));
  const originalWhs = [...new Set(selectedItems.map(i => i.warehouse).filter(Boolean))];
  let allWhs;
  try { allWhs = await inventoryRepo.getWarehouses(); } catch (_) { allWhs = []; }
  const whSet = new Set([...originalWhs, ...allWhs]);
  const whList = await whReg().pickable(Array.from(whSet));
  if (!whList.length && whSet.size) { // WH-R1 — every place was removed (never taken by the one-place pick below)
    const rows = [[{ text: '◀️ Back', callback_data: 'crf:back:items' }, { text: '❌ Cancel', callback_data: 'crf:cancel' }]];
    const msg = await editOrSend(bot, chatId, session.flowMessageId, 'No place to return to is open. Restore one first.', { reply_markup: { inline_keyboard: rows } });
    trackMsg(session, msg); saveSession(userId, session); return;
  }
  if (whList.length === 0 && originalWhs.length === 1) {
    session.returnWarehouse = originalWhs[0]; session.step = 'confirm'; saveSession(userId, session);
    await renderReturnConfirm(bot, chatId, userId, session); return;
  }
  const rows = whList.map(wh => {
    const isOrig = originalWhs.includes(wh);
    return [{ text: `🏭 ${wh}${isOrig ? ' (original)' : ''}`, callback_data: cbSafe(`crf:rtwh:${wh}`) }];
  });
  rows.push([{ text: '◀️ Back', callback_data: 'crf:back:items' }, { text: '❌ Cancel', callback_data: 'crf:cancel' }]);
  const selCount = (session.selectedItemIds || []).length;
  const text = `🔄 *Return Catalog*\n✓ Type: ${session.returnRecipientType}\n✓ Person: ${session.returnPersonName}\n✓ Items: ${selCount} selected\n\nReturn to which warehouse?`;
  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderReturnConfirm(bot, chatId, userId, session) {
  const selectedItems = (session.availableReturnItems || []).filter(i => (session.selectedItemIds || []).includes(i.ledgerId));
  const labelOf = loadLabels(selectedItems.map((i) => i.load));
  const itemLines = selectedItems.map(i => {
    const sizeIcon = i.catalogSize === 'Big' ? '📘' : '📗';
    // CAT-L1 — each comes back to the load it was taken from.
    const loadStr = catalogueLoad.text(i.load) ? ` · load ${mdEscape(labelOf(i.load))}` : '';
    return `  • ${i.design} ${sizeIcon}${i.catalogSize} ×${i.quantity}${loadStr}`;
  }).join('\n');
  const text = `🔄 *Return Catalog — Confirm*\n\n📋 Type: *${session.returnRecipientType}*\n👤 Person: *${session.returnPersonName}*\n🏭 Return to: *${session.returnWarehouse}*\n\nItems to return:\n${itemLines}`;
  const kb = { inline_keyboard: [
    [{ text: '✅ Submit for Approval', callback_data: 'crf:submit' }],
    [{ text: '◀️ Back', callback_data: 'crf:back:warehouse' }, { text: '❌ Cancel', callback_data: 'crf:cancel' }],
  ] };
  const msg = await editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
  trackMsg(session, msg); session.step = 'confirm'; saveSession(userId, session);
}

async function submitReturn(bot, chatId, userId, session) {
  const requestId = crypto.randomUUID();
  const displayName = await getDisplayName(userId);
  const selectedItems = (session.availableReturnItems || []).filter(i => (session.selectedItemIds || []).includes(i.ledgerId));
  const actionJSON = {
    action: 'catalog_return', recipientType: session.returnRecipientType,
    recipientName: session.returnPersonName, returnItems: selectedItems,
    returnWarehouse: session.returnWarehouse, requestedBy: String(userId),
    date: new Date().toISOString().split('T')[0],
  };
  // APG-1 — raised through the gate: a double tap is one request.
  const raised = await require('../services/approvalGate').raise({ requestId, fresh: true, audit: false, userId: String(userId), actionJSON, riskReason: 'Catalog return requires approval'});
  if (!raised.created) return;
  // APU-1: itemize WHICH catalogs come back — the count-only card asked
  // admins to approve items they couldn't see. CAT-L1: the one card
  // 🛂 Approvals and the reminder rebuild (size, quantity, place, load).
  const summary = buildCatalogueMoveCard(actionJSON);
  await notifyAdminsApprovalRequest(bot, requestId, displayName, summary, 'Catalog return requires approval', String(userId));
  await auditLogRepo.append('catalog_return_request', actionJSON, String(userId));
  await safeDelete(bot, chatId, session.flowMessageId);
  const text = `✅ *Return Request Submitted*\n\n👤 ${session.returnPersonName} (${session.returnRecipientType})\n📦 Items: ${selectedItems.length}\n🏭 Return to: ${session.returnWarehouse}\nRequest ID: \`${requestId}\`\n\nWaiting for admin approval.`;
  await bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
  sessionStore.clear(userId);
}

async function handleReturnCb(bot, callbackQuery) {
  const data = callbackQuery.data;
  const chatId = callbackQuery.message.chat.id;
  const userId = String(callbackQuery.from.id);

  if (data === 'crf:cancel') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Cancelled' });
    const s = sessionStore.get(userId);
    if (s) await safeDelete(bot, chatId, s.flowMessageId);
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '❌ Return flow cancelled.');
    return true;
  }
  const session = sessionStore.get(userId);
  if (!session || session.type !== 'catalog_return_flow') {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Session expired. Please start again.' });
    return true;
  }
  await bot.answerCallbackQuery(callbackQuery.id);

  if (data.startsWith('crf:type:')) {
    session.returnRecipientType = data.replace('crf:type:', '');
    session.step = 'person'; saveSession(userId, session);
    await renderReturnPersonPicker(bot, chatId, userId, session);
    return true;
  }
  if (data.startsWith('crf:person:')) {
    session.returnPersonName = data.replace('crf:person:', '');
    session.step = 'items'; session.selectedItemIds = []; saveSession(userId, session);
    await renderReturnItems(bot, chatId, userId, session);
    return true;
  }
  if (data.startsWith('crf:toggle:')) {
    const lid = data.replace('crf:toggle:', '');
    const sel = session.selectedItemIds || [];
    const idx = sel.indexOf(lid);
    if (idx >= 0) sel.splice(idx, 1); else sel.push(lid);
    session.selectedItemIds = sel; saveSession(userId, session);
    await renderReturnItems(bot, chatId, userId, session);
    return true;
  }
  if (data === 'crf:select_all') {
    session.selectedItemIds = (session.availableReturnItems || []).map(i => i.ledgerId);
    saveSession(userId, session);
    await renderReturnItems(bot, chatId, userId, session);
    return true;
  }
  if (data === 'crf:confirm_items') {
    session.step = 'warehouse'; saveSession(userId, session);
    await renderReturnWhPicker(bot, chatId, userId, session);
    return true;
  }
  if (data.startsWith('crf:rtwh:')) {
    session.returnWarehouse = data.replace('crf:rtwh:', '');
    if (whReg().isIn(await whReg().removedSet('lenient'), session.returnWarehouse)) { delete session.returnWarehouse; await renderReturnWhPicker(bot, chatId, userId, session); return true; }
    session.step = 'confirm'; saveSession(userId, session);
    await renderReturnConfirm(bot, chatId, userId, session);
    return true;
  }
  if (data === 'crf:submit') { await submitReturn(bot, chatId, userId, session); return true; }

  if (data.startsWith('crf:back:')) {
    const target = data.replace('crf:back:', '');
    if (target === 'type') {
      delete session.returnRecipientType; delete session.returnPersonName;
      session.selectedItemIds = []; session.step = 'recipient_type'; saveSession(userId, session);
      const msg = await renderReturnTypePicker(bot, chatId, session.flowMessageId);
      trackMsg(session, msg); saveSession(userId, session);
      return true;
    }
    if (target === 'person') {
      delete session.returnPersonName; session.selectedItemIds = [];
      session.step = 'person'; saveSession(userId, session);
      await renderReturnPersonPicker(bot, chatId, userId, session);
      return true;
    }
    if (target === 'items') {
      session.step = 'items'; saveSession(userId, session);
      await renderReturnItems(bot, chatId, userId, session);
      return true;
    }
    if (target === 'warehouse') {
      delete session.returnWarehouse; session.step = 'warehouse'; saveSession(userId, session);
      await renderReturnWhPicker(bot, chatId, userId, session);
      return true;
    }
    return true;
  }
  return true;
}

/* ═══════════════════════════════════════════════════════════════════
   FLOW 5 — CATALOG TRACKER  (prefix ctr:)
   ═══════════════════════════════════════════════════════════════════ */

async function startCatalogTracker(bot, chatId, userId, messageId) {
  // CAT-H1 (owner, 04-Dec-2026: "I want to see the sample catalogue same
  // like the picture above to know the quantity of each catalogue remaining
  // with us") — the tile opens on the catalogues BY DESIGN; the tracker's
  // other views are one tap away under 📊 More views (ctr:back).
  const session = { type: 'catalog_tracker', step: 'by_design', flowMessageId: messageId || null };
  let msg;
  try {
    msg = await catalogueHoldingsView.showList(bot, chatId, session, 0);
  } catch (e) {
    logger.warn(`catalog tracker: the design list could not be drawn (${e.message}); showing the menu`);
    session.step = 'menu';
    msg = await renderTrackerMenu(bot, chatId, messageId);
  }
  trackMsg(session, msg); saveSession(userId, session);
}

async function renderTrackerMenu(bot, chatId, messageId) {
  const text = '📊 *Catalog Tracker*\n\nSelect a view:';
  const kb = { inline_keyboard: [
    [{ text: '📚 By Design', callback_data: 'ctr:dv:l:0' }],
    [{ text: '📦 Stock Overview', callback_data: 'ctr:stock' }],
    [{ text: '👤 By Customer', callback_data: 'ctr:customers' }],
    [{ text: '🧑‍💼 By Marketer', callback_data: 'ctr:marketers' }],
    [{ text: '📋 Marketer Profiles', callback_data: 'ctr:profiles' }],
    [{ text: '🕐 Recent Activity', callback_data: 'ctr:recent' }],
  ] };
  return editOrSend(bot, chatId, messageId, text, { parse_mode: 'Markdown', reply_markup: kb });
}

async function renderStockWhPicker(bot, chatId, session) {
  let warehouses;
  try { warehouses = await inventoryRepo.getWarehouses(); } catch (_) { warehouses = []; }
  const rows = [[{ text: '📊 All Warehouses', callback_data: 'ctr:stk_wh:__all__' }]];
  for (const wh of warehouses) rows.push([{ text: `🏭 ${wh}`, callback_data: cbSafe(`ctr:stk_wh:${wh}`) }]);
  rows.push([{ text: '◀️ Back', callback_data: 'ctr:back' }]);
  return editOrSend(bot, chatId, session.flowMessageId, '📦 *Stock Overview*\n\nSelect warehouse:', { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function renderStockView(bot, chatId, session, warehouse) {
  let stock;
  if (warehouse === '__all__') stock = await catalogStockRepo.getAll();
  else stock = await catalogStockRepo.findByWarehouse(warehouse);
  if (!stock.length) {
    const whLabel = warehouse === '__all__' ? 'All' : warehouse;
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:stock' }]] };
    return editOrSend(bot, chatId, session.flowMessageId, `📦 *Stock — ${whLabel}*\n\n_No catalog stock found._`, { parse_mode: 'Markdown', reply_markup: kb });
  }
  const designMap = new Map();
  for (const s of stock) {
    const key = `${s.design}|${s.warehouse}`;
    if (!designMap.has(key)) designMap.set(key, { design: s.design, warehouse: s.warehouse, sizes: {} });
    // CAT-L1 — a size is on one row per load: its numbers are the SUM of the loads.
    const sizes = designMap.get(key).sizes;
    const c = sizes[s.catalog_size] || (sizes[s.catalog_size] = { inOffice: 0, withCust: 0, withMkt: 0 });
    c.inOffice += s.in_office_qty; c.withCust += s.with_customers_qty; c.withMkt += s.with_marketers_qty;
  }
  const lines = [];
  for (const [, d] of designMap) {
    let line = `📋 *${d.design}*`;
    if (warehouse === '__all__') line += ` (${d.warehouse})`;
    const parts = [];
    for (const [size, c] of Object.entries(d.sizes)) {
      const icon = size === 'Big' ? '📘' : '📗';
      parts.push(`${icon}${size}: ${c.inOffice} office / ${c.withCust} cust / ${c.withMkt} mkt`);
    }
    line += '\n  ' + parts.join('\n  ');
    lines.push(line);
  }
  const page = session.stockPage || 0;
  const perPage = 10;
  const totalPages = Math.ceil(lines.length / perPage);
  const pageLines = lines.slice(page * perPage, (page + 1) * perPage);
  const whLabel = warehouse === '__all__' ? 'All Warehouses' : warehouse;
  let text = `📦 *Stock — ${whLabel}*\n\n` + pageLines.join('\n\n');
  const navRow = [];
  if (totalPages > 1) {
    if (page > 0) navRow.push({ text: '◀️ Prev', callback_data: 'ctr:stkpg:prev' });
    navRow.push({ text: `${page + 1}/${totalPages}`, callback_data: 'ctr:noop' });
    if (page < totalPages - 1) navRow.push({ text: 'Next ▶️', callback_data: 'ctr:stkpg:next' });
  }
  const rows = [];
  if (navRow.length) rows.push(navRow);
  rows.push([{ text: '◀️ Back', callback_data: 'ctr:stock' }]);
  return editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function renderCustView(bot, chatId, session) {
  const allLedger = await catalogLedgerRepo.getAll();
  const active = allLedger.filter(e => e.status === 'active' && e.recipient_type === 'customer');
  const custMap = new Map();
  for (const e of active) {
    const key = e.recipient_name.toLowerCase();
    if (!custMap.has(key)) custMap.set(key, { name: e.recipient_name, count: 0 });
    custMap.get(key).count += e.quantity;
  }
  if (!custMap.size) {
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:back' }]] };
    return editOrSend(bot, chatId, session.flowMessageId, '👤 *Catalogs by Customer*\n\n_No active catalog entries with customers._', { parse_mode: 'Markdown', reply_markup: kb });
  }
  const rows = [];
  for (const [, c] of custMap) rows.push([{ text: `👤 ${c.name} (${c.count} catalogs)`, callback_data: cbSafe(`ctr:cust:${c.name}`) }]);
  rows.push([{ text: '◀️ Back', callback_data: 'ctr:back' }]);
  return editOrSend(bot, chatId, session.flowMessageId, '👤 *Catalogs by Customer*\n\nSelect customer:', { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/** CAT-L1 — ` · load 05-Dec-2026` on a holding taken from a named load; nothing for earlier stock. */
function loadSuffix(e, labelOf) {
  return catalogueLoad.text(loadOf(e)) ? ` · load ${mdEscape(labelOf(loadOf(e)))}` : '';
}

async function renderCustDetail(bot, chatId, session, name) {
  const items = await catalogLedgerRepo.findActive(name, 'customer');
  if (!items.length) {
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:customers' }]] };
    return editOrSend(bot, chatId, session.flowMessageId, `👤 *${name}*\n\n_No active catalog entries._`, { parse_mode: 'Markdown', reply_markup: kb });
  }
  const labelOf = loadLabels(items.map(loadOf));
  const lines = items.map(e => {
    const sizeIcon = e.catalog_size === 'Big' ? '📘' : '📗';
    return `  • ${e.design} ${sizeIcon}${e.catalog_size} ×${e.quantity} (since ${fmtDate(e.date_out)})${loadSuffix(e, labelOf)}`;
  });
  const text = `👤 *${name}*\n\nActive catalogs:\n${lines.join('\n')}`;
  const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:customers' }]] };
  return editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
}

async function renderMktView(bot, chatId, session) {
  const allLedger = await catalogLedgerRepo.getAll();
  const active = allLedger.filter(e => e.status === 'active' && e.recipient_type === 'marketer');
  const mktMap = new Map();
  for (const e of active) {
    const key = e.recipient_name.toLowerCase();
    if (!mktMap.has(key)) mktMap.set(key, { name: e.recipient_name, count: 0, oldestOut: null });
    const m = mktMap.get(key);
    m.count += e.quantity;
    if (e.date_out && (!m.oldestOut || e.date_out < m.oldestOut)) m.oldestOut = e.date_out;
  }
  if (!mktMap.size) {
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:back' }]] };
    return editOrSend(bot, chatId, session.flowMessageId, '🧑‍💼 *Catalogs by Marketer*\n\n_No active catalog loans with marketers._', { parse_mode: 'Markdown', reply_markup: kb });
  }
  const rows = [];
  for (const [, m] of mktMap) {
    const daysOut = m.oldestOut ? Math.floor((Date.now() - new Date(m.oldestOut).getTime()) / 86400000) : '?';
    rows.push([{ text: `🧑‍💼 ${m.name} (${m.count} catalogs, ${daysOut}d)`, callback_data: cbSafe(`ctr:mkt:${m.name}`) }]);
  }
  rows.push([{ text: '◀️ Back', callback_data: 'ctr:back' }]);
  return editOrSend(bot, chatId, session.flowMessageId, '🧑‍💼 *Catalogs by Marketer*\n\nSelect marketer:', { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function renderMktDetail(bot, chatId, userId, session, name) {
  const items = await catalogLedgerRepo.findActive(name, 'marketer');
  const marketer = await marketersRepo.findByName(name);
  const labelOf = loadLabels(items.map(loadOf));
  const lines = items.map(e => {
    const sizeIcon = e.catalog_size === 'Big' ? '📘' : '📗';
    const daysOut = e.date_out ? Math.floor((Date.now() - new Date(e.date_out).getTime()) / 86400000) : '?';
    return `  • ${e.design} ${sizeIcon}${e.catalog_size} ×${e.quantity} (${fmtDate(e.date_out)}, ${daysOut}d)${loadSuffix(e, labelOf)}`;
  });
  let text = `🧑‍💼 *${name}*\n`;
  if (marketer) text += `📞 ${marketer.phone || '—'} · 📍 ${marketer.area || '—'}\n`;
  text += `\nActive loans:\n${lines.length ? lines.join('\n') : '_None_'}`;

  if (marketer && marketer.person_photo_file_id) {
    await safeDelete(bot, chatId, session.flowMessageId);
    await cleanTrackerPhotos(bot, chatId, session);
    try {
      const pm = await bot.sendPhoto(chatId, marketer.person_photo_file_id, { caption: `👤 ${name}` });
      session.trackerPhotoMsgIds = [pm.message_id];
    } catch (_) { /* ignore */ }
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:marketers' }]] };
    const msg = await bot.sendMessage(chatId, text, { parse_mode: 'Markdown', reply_markup: kb });
    trackMsg(session, msg); saveSession(userId, session);
    return msg;
  }
  const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:marketers' }]] };
  return editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
}

async function renderProfilesView(bot, chatId, session) {
  const all = await marketersRepo.getAll();
  if (!all.length) {
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:back' }]] };
    return editOrSend(bot, chatId, session.flowMessageId, '📋 *Marketer Profiles*\n\n_No marketers registered._', { parse_mode: 'Markdown', reply_markup: kb });
  }
  const rows = all.map(m => {
    const icon = m.status === 'active' ? '✅' : m.status === 'pending' ? '⏳' : '❌';
    return [{ text: `${icon} ${m.name} (${m.area || '—'})`, callback_data: cbSafe(`ctr:prof:${m.marketer_id}`) }];
  });
  rows.push([{ text: '◀️ Back', callback_data: 'ctr:back' }]);
  return editOrSend(bot, chatId, session.flowMessageId, '📋 *Marketer Profiles*\n\nSelect profile:', { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function renderProfileDetail(bot, chatId, userId, session, marketerId) {
  const m = await marketersRepo.findById(marketerId);
  if (!m) {
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:profiles' }]] };
    return editOrSend(bot, chatId, session.flowMessageId, '⚠️ Marketer not found.', { reply_markup: kb });
  }
  const statusIcon = m.status === 'active' ? '✅' : m.status === 'pending' ? '⏳' : '❌';
  const text = `📋 *Marketer Profile*\n\n👤 Name: *${m.name}*\n📞 Phone: ${m.phone || '—'}\n📍 Area: ${m.area || '—'}\n${statusIcon} Status: ${m.status}\n📅 Registered: ${fmtDate(m.created_at)}`;

  await safeDelete(bot, chatId, session.flowMessageId);
  await cleanTrackerPhotos(bot, chatId, session);
  const photoMsgIds = [];
  if (m.person_photo_file_id) {
    try { const pm = await bot.sendPhoto(chatId, m.person_photo_file_id, { caption: `👤 ${m.name}` }); photoMsgIds.push(pm.message_id); } catch (_) { /* ignore */ }
  }
  if (m.catalog_photo_file_id) {
    try { const cm = await bot.sendPhoto(chatId, m.catalog_photo_file_id, { caption: `📚 ${m.name} — catalogs` }); photoMsgIds.push(cm.message_id); } catch (_) { /* ignore */ }
  }
  session.trackerPhotoMsgIds = photoMsgIds;
  const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:profiles' }]] };
  const msg = await bot.sendMessage(chatId, text, { parse_mode: 'Markdown', reply_markup: kb });
  trackMsg(session, msg); saveSession(userId, session);
  return msg;
}

async function renderRecentActivity(bot, chatId, session) {
  const recent = await catalogLedgerRepo.getRecent(15);
  if (!recent.length) {
    const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:back' }]] };
    return editOrSend(bot, chatId, session.flowMessageId, '🕐 *Recent Catalog Activity*\n\n_No activity found._', { parse_mode: 'Markdown', reply_markup: kb });
  }
  const lines = recent.map(e => {
    const sizeIcon = e.catalog_size === 'Big' ? '📘' : '📗';
    const actionIcon = e.action === 'supply' ? '📦' : e.action === 'loan' ? '📚' : e.action === 'return' ? '🔄' : '📋';
    return `${actionIcon} ${e.design} ${sizeIcon}${e.catalog_size} ×${e.quantity} → ${e.recipient_name} (${fmtDate(e.created_at || e.date_out)})`;
  });
  const text = '🕐 *Recent Catalog Activity*\n\n' + lines.join('\n');
  const kb = { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'ctr:back' }]] };
  return editOrSend(bot, chatId, session.flowMessageId, text, { parse_mode: 'Markdown', reply_markup: kb });
}

async function cleanTrackerPhotos(bot, chatId, session) {
  if (session.trackerPhotoMsgIds) {
    for (const mid of session.trackerPhotoMsgIds) await safeDelete(bot, chatId, mid);
    delete session.trackerPhotoMsgIds;
  }
}

async function handleTrackerCb(bot, callbackQuery) {
  const data = callbackQuery.data;
  const chatId = callbackQuery.message.chat.id;
  const userId = String(callbackQuery.from.id);

  let session = sessionStore.get(userId);
  if (!session || session.type !== 'catalog_tracker') {
    session = { type: 'catalog_tracker', step: 'menu', flowMessageId: callbackQuery.message.message_id };
    saveSession(userId, session);
  }
  await bot.answerCallbackQuery(callbackQuery.id);
  if (data === 'ctr:noop') return true;

  // CAT-H1 — catalogues by design (list · design · with us · with customers).
  if (data.startsWith('ctr:dv:')) {
    await cleanTrackerPhotos(bot, chatId, session);
    session.step = 'by_design';
    const msg = await catalogueHoldingsView.handle(bot, chatId, session, data);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }

  if (data === 'ctr:back') {
    await cleanTrackerPhotos(bot, chatId, session);
    const msg = await renderTrackerMenu(bot, chatId, session.flowMessageId);
    trackMsg(session, msg); session.step = 'menu'; saveSession(userId, session);
    return true;
  }
  if (data === 'ctr:stock') {
    await cleanTrackerPhotos(bot, chatId, session);
    session.step = 'stock_wh';
    const msg = await renderStockWhPicker(bot, chatId, session);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data.startsWith('ctr:stk_wh:')) {
    session.stockWarehouse = data.replace('ctr:stk_wh:', '');
    session.stockPage = 0; session.step = 'stock_view';
    const msg = await renderStockView(bot, chatId, session, session.stockWarehouse);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data === 'ctr:stkpg:prev') {
    session.stockPage = Math.max(0, (session.stockPage || 0) - 1);
    const msg = await renderStockView(bot, chatId, session, session.stockWarehouse);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data === 'ctr:stkpg:next') {
    session.stockPage = (session.stockPage || 0) + 1;
    const msg = await renderStockView(bot, chatId, session, session.stockWarehouse);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data === 'ctr:customers') {
    await cleanTrackerPhotos(bot, chatId, session);
    session.step = 'customers';
    const msg = await renderCustView(bot, chatId, session);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data.startsWith('ctr:cust:')) {
    session.step = 'customer_detail';
    const msg = await renderCustDetail(bot, chatId, session, data.replace('ctr:cust:', ''));
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data === 'ctr:marketers') {
    await cleanTrackerPhotos(bot, chatId, session);
    session.step = 'marketers';
    const msg = await renderMktView(bot, chatId, session);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data.startsWith('ctr:mkt:')) {
    session.step = 'marketer_detail';
    const msg = await renderMktDetail(bot, chatId, userId, session, data.replace('ctr:mkt:', ''));
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data === 'ctr:profiles') {
    await cleanTrackerPhotos(bot, chatId, session);
    session.step = 'profiles';
    const msg = await renderProfilesView(bot, chatId, session);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data.startsWith('ctr:prof:')) {
    session.step = 'profile_detail';
    const msg = await renderProfileDetail(bot, chatId, userId, session, data.replace('ctr:prof:', ''));
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  if (data === 'ctr:recent') {
    await cleanTrackerPhotos(bot, chatId, session);
    session.step = 'recent';
    const msg = await renderRecentActivity(bot, chatId, session);
    trackMsg(session, msg); saveSession(userId, session);
    return true;
  }
  return true;
}

/* ═══════════════════════════════════════════════════════════════════
   MAIN DISPATCHERS
   ═══════════════════════════════════════════════════════════════════ */

async function handleCatalogFlowCallback(bot, callbackQuery) {
  const data = callbackQuery.data || '';
  try {
    if (data.startsWith('mkr:')) return await handleMkrCallback(bot, callbackQuery);
    if (data.startsWith('csf:')) return await handleCatFlowCb(bot, callbackQuery, 'csf');
    if (data.startsWith('clf:')) return await handleCatFlowCb(bot, callbackQuery, 'clf');
    if (data.startsWith('crf:')) return await handleReturnCb(bot, callbackQuery);
    if (data.startsWith('ctr:')) return await handleTrackerCb(bot, callbackQuery);
  } catch (e) {
    logger.error('catalogFlowController callback error:', e);
    try { await bot.answerCallbackQuery(callbackQuery.id, { text: 'An error occurred. Please try again.' }); } catch (_) { /* ignore */ }
  }
  return false;
}

async function handleCatalogFlowTextStep(bot, chatId, userId, text) {
  try {
    if (await handleMarketerRegTextStep(bot, chatId, userId, text)) return true;
    if (await handleCatFlowText(bot, chatId, userId, text)) return true;
  } catch (e) {
    logger.error('catalogFlowController text handler error:', e);
  }
  return false;
}

async function handleCatalogFlowPhotoStep(bot, chatId, userId, msg) {
  try {
    if (await handleMarketerRegPhotoStep(bot, chatId, userId, msg)) return true;
  } catch (e) {
    logger.error('catalogFlowController photo handler error:', e);
  }
  return false;
}

/* ═══════════════════════════════════════════════════════════════════════
 * MANAGE CATALOG STOCK (admin) — prefix `cms:`
 * Add / view / adjust physical catalog inventory per design×size×warehouse.
 * ═══════════════════════════════════════════════════════════════════════ */

const CMS_PAGE_SIZE = 10;

async function startManageCatalogStock(bot, chatId, userId, messageId) {
  if (!config.access.adminIds.includes(userId)) {
    await bot.sendMessage(chatId, 'Admin only.');
    return;
  }
  await showCmsMainMenu(bot, chatId, userId, messageId);
}

async function showCmsMainMenu(bot, chatId, userId, messageId) {
  const rows = [
    [{ text: '➕ Add Catalog Stock', callback_data: 'cms:add' }],
    [{ text: '📋 View / Edit Stock', callback_data: 'cms:list' }],
    [{ text: '📊 Stock Summary', callback_data: 'cms:summary' }],
  ];
  await editOrSend(bot, chatId, messageId,
    '🗂️ *Manage Catalog Stock*\n\nAdd new catalog entries, view current stock, or adjust quantities.',
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showCmsAddDesignPrompt(bot, chatId, userId, messageId) {
  sessionStore.clear(userId);
  saveSession(userId, { type: 'cms_add_flow', step: 'design', addId: newCmsAddId() });

  let designs = [];
  try {
    const raw = await inventoryRepo.getDistinctDesigns();
    designs = [...new Set(raw.map((d) => (d.design || '').trim()).filter(Boolean))].sort();
  } catch (_) {}

  const visible = designs.slice(0, 18);
  const rows = [];
  for (let i = 0; i < visible.length; i += 3) {
    const row = [];
    for (let j = i; j < Math.min(i + 3, visible.length); j++) {
      row.push({ text: visible[j], callback_data: cbSafe(`cms:adg:${visible[j]}`) });
    }
    rows.push(row);
  }
  rows.push([{ text: '✏️ Type a design number', callback_data: 'cms:adtype' }]);
  rows.push([{ text: '◀️ Back', callback_data: 'cms:back' }]);

  const sent = await editOrSend(bot, chatId, messageId,
    '➕ *Add Catalog Stock*\n\nStep 1/4 — Pick a design number:',
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
  const s = sessionStore.get(userId);
  if (s && sent) trackMsg(s, sent);
  if (s) saveSession(userId, s);
}

async function showCmsAddSizePicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'size';
  saveSession(userId, session);

  const rows = [
    [{ text: '📘 Big', callback_data: 'cms:asz:Big' }, { text: '📗 Small', callback_data: 'cms:asz:Small' }],
    [{ text: '◀️ Back', callback_data: 'cms:aback:design' }],
  ];
  await editOrSend(bot, chatId, session.flowMessageId,
    `➕ *Add Catalog Stock*\n\n✓ Design: *${session.design}*\n\nStep 2/4 — Pick catalog size:`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showCmsAddWarehousePicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'warehouse';
  saveSession(userId, session);

  let warehouses = [];
  try { warehouses = await whReg().pickable(await inventoryRepo.getWarehouses()); } catch (_) {}
  if (!warehouses.length) {
    await editOrSend(bot, chatId, session.flowMessageId,
      '⚠️ No warehouses found in inventory.', { parse_mode: 'Markdown' });
    return;
  }

  const rows = warehouses.map((w) => [{ text: `🏭 ${w}`, callback_data: cbSafe(`cms:awh:${w}`) }]);
  rows.push([{ text: '◀️ Back', callback_data: 'cms:aback:size' }]);

  await editOrSend(bot, chatId, session.flowMessageId,
    `➕ *Add Catalog Stock*\n\n✓ Design: *${session.design}*\n✓ Size: *${session.catalogSize}*\n\nStep 3/4 — Pick warehouse:`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showCmsAddQuantityPicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'quantity';
  saveSession(userId, session);

  // CAT-L1 — ➕ Add raises the EARLIER-STOCK row of this design + size +
  // place (or makes it). It never makes a load: a load is an approved
  // 📥 Catalogue Entry.
  const all = await catalogStockRepo.getAll();
  const held = rowsOf(all, session.design, session.catalogSize, session.warehouse, '');
  let existNote = held[0] ? `\n\n_Existing stock: ${held[0].in_office_qty} in office_` : '';
  if (held.length > 1) existNote = `\n\n⚠️ The sheet holds this design, size and place in ${held.length} rows (${rowNumbers(held)}). Nothing can be added until they are one row.`;
  else if (rowsAtPlace(all, session.design, session.catalogSize, session.warehouse).some((r) => loadOf(r))) {
    existNote += '\n\n_This adds to earlier stock. A new load comes only from 📥 Catalogue Entry._';
  }

  const rows = [
    [
      { text: '5', callback_data: 'cms:aqt:5' },
      { text: '10', callback_data: 'cms:aqt:10' },
      { text: '20', callback_data: 'cms:aqt:20' },
      { text: '50', callback_data: 'cms:aqt:50' },
    ],
    [{ text: '✏️ Custom', callback_data: 'cms:aqt:__custom__' }],
    [{ text: '◀️ Back', callback_data: 'cms:aback:warehouse' }],
  ];

  await editOrSend(bot, chatId, session.flowMessageId,
    `➕ *Add Catalog Stock*\n\n✓ Design: *${session.design}*\n✓ Size: *${session.catalogSize}*\n✓ Warehouse: *${session.warehouse}*\n\nStep 4/4 — How many catalogs to add?${existNote}`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/** A catalogue stock read that failed inside one of the admin tool's writes: nothing is written on it. */
const CMS_UNREAD = Symbol('catalogue stock unread');
const CMS_UNSAVED = Symbol('catalogue stock not saved');
const CMS_UNSEEN = Symbol('catalogue stock write not seen yet');
const CMS_UNCLEAR = Symbol('catalogue stock write unclear');
const CMS_DOUBLED = Symbol('catalogue stock held in two rows');
// WH-R1 — the place was removed / the removed list could not be read / a second tap of a Submit already written.
const CMS_WH_REMOVED = Symbol('catalogue stock place removed');
const CMS_WH_UNREAD = Symbol('removed list unread');
const CMS_CLOSED = Symbol('catalogue stock add already closed');
const CMS_OVERTAKEN = Symbol('catalogue stock add overtaken while it waited');
/** Results after which the session stays open (the quantity can be sent again). */
const CMS_KEPT = new Set([CMS_UNREAD, CMS_UNSAVED, CMS_UNSEEN, CMS_UNCLEAR, CMS_DOUBLED]);
/**
 * One ➕ Add from its first screen to its write. A Submit tap that waited
 * (for the lock) goes on only while the session in the store is still this
 * Add: not after another tap of it wrote, and not after a new Add was opened.
 */
let cmsAddSeq = 0;
const newCmsAddId = () => `${Date.now().toString(36)}-${(cmsAddSeq += 1)}`;
/**
 * The Submits of each person that were already ANSWERED, as the Add's id
 * with the values sent: its row was written, its write's answer was not
 * clear (the person was warned), or it was told that it was not added. A tap
 * that waited and finds its Add gone is such a Submit tapped again when it
 * carries the same id and the same values: it is passed over in silence
 * (one answer for one entry, however often it was tapped). Any other tap
 * that finds its Add gone is TOLD that it was not added (another quantity,
 * another place after Back, a second Add finished meanwhile, an Add the
 * person left while the tap waited): the live code wrote those, and passing
 * them over in silence lost an entry nobody was told about. Nothing is
 * written or withheld on this memory: it only chooses between saying
 * nothing and saying so. The last few per person are kept (an id belongs to
 * one Add, so an older entry can never be met again).
 */
const cmsAnswered = new Map();
const CMS_ANSWERED_KEPT = 20;
const cmsWasAnswered = (userId, sig) => (cmsAnswered.get(String(userId)) || []).includes(sig);
const cmsNoteAnswered = (userId, sig) => {
  const k = String(userId);
  const list = (cmsAnswered.get(k) || []).filter((x) => x !== sig);
  list.push(sig);
  cmsAnswered.set(k, list.slice(-CMS_ANSWERED_KEPT));
};
const cmsSubmitSig = (s, qty) => [s.addId, s.design, s.catalogSize, s.warehouse, qty]
  .map((v) => String(v === undefined || v === null ? '' : v).trim()).join('\u0001');
// True wherever it can appear (the Add was closed by an earlier save, by the
// person, or renewed after an unclear write), and it never tells the person
// to add again without looking: an earlier entry may be in the sheet.
const cmsOvertakenText = (s, qty) =>
  `⚠️ Not added: ${s.design} · ${s.catalogSize} · ${qty} at ${s.warehouse}. It had to wait and was not saved. Open 📋 View stock before you add it again.`;
/**
 * FIX-CMSSTALE — is the session in the store an ➕ Add that already holds
 * these fields? A chip of an earlier Add card (or one tapped while another
 * screen's session is open) is not acted on: the Add's chips wrote onto
 * whatever session was there.
 */
const isCmsAdd = (s, needs = []) => !!s && s.type === 'cms_add_flow' && needs.every((k) => s[k] !== undefined && s[k] !== null && String(s[k]).trim() !== '');
const CMS_STALE_TEXT = '⚠️ Nothing was added: that button is from an earlier screen. Open ➕ Add Catalog Stock again.';
const CMS_UNREAD_TEXT = '⚠️ The catalogue stock could not be read right now, so nothing was changed. Try again in a minute.';
/**
 * The sheet holds this design + size + place in more than one row (typed in
 * by hand, twice: `Store One` and `Store  One`). The tool never chooses
 * between them: it changes neither and names the rows (review, round 3:
 * the list showed both rows and every tap changed the first one).
 */
const cmsDoubledText = (design, size, place, rows) =>
  `⚠️ Nothing was changed: ${doubledText(design, size, place, rows)}. ${MAKE_ONE} Until then the bot changes neither.`;

async function submitCmsAdd(bot, chatId, userId) {
  const stored = sessionStore.get(userId);
  if (!stored) return;
  // FIX-CMSSNAP: this Submit saves what its card showed when it was tapped.
  // The store hands out the session object itself, and the next chip
  // handler writes onto that object before it saves: a design, size or place
  // chip of an older card, tapped while this row was still being saved,
  // changed what was saved (and the place that was checked against the
  // removed list was then not the place that was written). A copy cannot be
  // changed by a later tap.
  const session = { ...stored };
  // FIX-CMSSTALE: only an Add that has its design, size and place writes.
  // An old quantity chip tapped while another screen's session was open used
  // to add a row with no design and no size from that session's fields.
  if (!isCmsAdd(session, ['design', 'catalogSize', 'warehouse'])) {
    await bot.sendMessage(chatId, CMS_STALE_TEXT);
    return;
  }

  const qty = parseInt(session.quantity, 10) || 0;
  if (qty <= 0) {
    await bot.sendMessage(chatId, '⚠️ Quantity must be greater than 0.');
    return;
  }

  // CAT-E1 — read and written inside the ONE catalogue lock, on a fresh
  // read, so an approval that is writing the same row cannot be overwritten
  // with the numbers this screen read before it. A sheet that could not be
  // read is not a sheet without the row: nothing is added on a failed read
  // (it would be a second row for the same design, size and place).
  let twins = [];
  const writeRow = () => withCatalogueLock(async () => {
    let held;
    try { held = await catalogStockRepo.findAllFresh(session.design, session.catalogSize, session.warehouse, ''); } catch (_) { return CMS_UNREAD; }
    if (held.length > 1) { twins = held; return CMS_DOUBLED; }
    const row = held[0] || null;
    if (row) {
      await catalogStockRepo.updateQty(
        row.rowIndex,
        row.in_office_qty + qty,
        row.with_customers_qty,
        row.with_marketers_qty,
      );
    } else {
      // A NEW row is sent ONCE, with its cells stored exactly as given (a
      // design such as 0746 or 10/11 stays the text it is, so the row is
      // found again). A write that answers with an error is looked for in
      // the sheet before anything is said: sent a second time on a guess,
      // it would be a second row for the same design, size and place.
      try {
        await sheetsClient.atomicWrite([catalogStockRepo.appendOp([{
          design: session.design, catalog_size: session.catalogSize, warehouse: session.warehouse,
          in_office_qty: qty, with_customers_qty: 0, with_marketers_qty: 0,
        }])]);
      } catch (e) {
        logger.warn(`Manage Catalog Stock: the new row for ${session.design} ${session.catalogSize} at ${session.warehouse} answered with an error: ${e && e.message}`);
        let landed;
        try { landed = await catalogStockRepo.findFresh(session.design, session.catalogSize, session.warehouse, ''); } catch (_) { return CMS_UNCLEAR; }
        // Refused by Google (a quota, a request it would not take): nothing
        // was written. Any other error does not say, and a write can land a
        // moment after its connection broke: "nothing was added" is then
        // not known, and a second add on top of a late row would double it.
        if (!landed) return sheetsClient.wasRefused(e) ? CMS_UNSAVED : CMS_UNSEEN;
      }
    }
    catalogStockRepo.invalidateCache();
    return row;
  });
  // WH-R1 — a direct write: the place is checked against the removed list
  // (strict), and the check and the write run together under the removal's
  // assign lock, taken OUTSIDE the catalogue lock, so a removal cannot fall
  // between them. No Telegram call inside it. Of several taps of one Submit
  // the first to get here writes: the session in the store must still be
  // this Add (`addId`), so a tap that waited while another wrote, or while
  // a new Add was opened, adds nothing and touches nothing. A Submit that
  // was already answered is passed over in silence when it is tapped again;
  // any other tap that is not taken is told so, once (`cmsAnswered`), after
  // the lock is released.
  //
  // Once its row is written the Add ENDS as it always has: the session in
  // the store is closed and the Add's card comes down, also when the person
  // opened another screen while the row was being written (that screen is
  // closed with it). Keeping that screen was tried twice and each way left
  // a worse corner (a session with no card; a card with live chips): the
  // Add's chips carry no mark of the Add they belong to, so nothing here
  // can tell whose card a message is.
  /** The session in the store, while it is still THIS Add's (else null). */
  const mine = () => {
    const cur = sessionStore.get(userId);
    return cur && cur.type === session.type && cur.addId === session.addId ? cur : null;
  };
  const sig = cmsSubmitSig(session, qty);
  const existing = await whReg().withAssignLock(async () => {
    if (!mine()) {
      if (cmsWasAnswered(userId, sig)) return CMS_CLOSED;
      cmsNoteAnswered(userId, sig);
      return CMS_OVERTAKEN;
    }
    let removedWh;
    try { removedWh = await whReg().removedSet('strict'); } catch (_) { return CMS_WH_UNREAD; }
    if (whReg().isIn(removedWh, session.warehouse)) return CMS_WH_REMOVED;
    const res = await writeRow();
    if (!CMS_KEPT.has(res)) {
      cmsNoteAnswered(userId, sig);
      sessionStore.clear(userId);
    } else if (res === CMS_UNSEEN || res === CMS_UNCLEAR) {
      cmsNoteAnswered(userId, sig);
      // The row may have landed: a tap already waiting behind this one must
      // not send it again. Under a new id the session is another Add to it;
      // a tap made after the warning adds as before. Only this Add's own
      // session is renewed: another screen's is left exactly as it is.
      const cur = mine();
      if (cur) saveSession(userId, { ...cur, addId: newCmsAddId() });
    }
    return res;
  });
  if (existing === CMS_CLOSED) return;
  // Plain text on purpose: a design or a place may hold a Markdown character.
  if (existing === CMS_OVERTAKEN) { await bot.sendMessage(chatId, cmsOvertakenText(session, qty)); return; }
  if (existing === CMS_WH_UNREAD) { await bot.sendMessage(chatId, '⚠️ Nothing was added: the warehouse list could not be checked just now. Try again.'); return; }
  if (existing === CMS_WH_REMOVED) { await bot.sendMessage(chatId, `⚠️ Nothing was added: ${session.warehouse} was removed.`); return; }
  // In each of these the session stays: the quantity can be tapped or typed again.
  if (existing === CMS_UNREAD) { await bot.sendMessage(chatId, CMS_UNREAD_TEXT); return; }
  if (existing === CMS_DOUBLED) { await bot.sendMessage(chatId, cmsDoubledText(session.design, session.catalogSize, session.warehouse, twins)); return; }
  if (existing === CMS_UNSAVED) { await bot.sendMessage(chatId, '⚠️ The catalogue stock could not be saved right now. Nothing was added. Try again in a minute.'); return; }
  if (existing === CMS_UNSEEN) {
    await bot.sendMessage(chatId, '⚠️ The row was sent and the answer was not clear. The sheet does not show it right now. Open 📋 View stock in a minute BEFORE adding again: the row may still arrive.');
    return;
  }
  if (existing === CMS_UNCLEAR) {
    await bot.sendMessage(chatId, '⚠️ The row was sent, the answer was not clear, and the sheet could not be read to see. Open 📋 View stock in a minute BEFORE adding again: the row may be there.');
    return;
  }

  const action = existing ? 'Updated' : 'Added';
  const newTotal = existing ? existing.in_office_qty + qty : qty;

  await safeDelete(bot, chatId, session.flowMessageId);
  sessionStore.clear(userId);

  const rows = [
    [{ text: '➕ Add more', callback_data: 'cms:add' }],
    [{ text: '📋 View stock', callback_data: 'cms:list' }],
    [{ text: '◀️ Back to menu', callback_data: 'cms:back' }],
  ];

  await bot.sendMessage(chatId,
    `✅ *${action} Catalog Stock*\n\n` +
    `Design: *${session.design}*\n` +
    `Size: *${session.catalogSize}*\n` +
    `Warehouse: *${session.warehouse}*\n` +
    `Added: *${qty}*\n` +
    `New in-office total: *${newTotal}*`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

async function showCmsStockList(bot, chatId, userId, page, messageId) {
  let all = [];
  try { all = await catalogStockRepo.getAll(); } catch (_) {}

  if (!all.length) {
    const rows = [[{ text: '➕ Add Catalog Stock', callback_data: 'cms:add' }], [{ text: '◀️ Back', callback_data: 'cms:back' }]];
    await editOrSend(bot, chatId, messageId,
      '📋 *Catalog Stock*\n\n_No catalog stock entries yet._\n\nTap "Add Catalog Stock" to get started.',
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
    return;
  }

  // A copy is sorted: the list the repository keeps stays in the order of the sheet's rows.
  // CAT-L1 — the loads of one design + size + place newest first, earlier stock last.
  all = [...all].sort((a, b) => a.design.localeCompare(b.design, undefined, { numeric: true }) || a.catalog_size.localeCompare(b.catalog_size) || a.warehouse.localeCompare(b.warehouse)
    || catalogueLoad.compare(loadOf(a), loadOf(b)));

  const totalPages = Math.max(1, Math.ceil(all.length / CMS_PAGE_SIZE));
  if (page < 0) page = 0;
  if (page >= totalPages) page = totalPages - 1;

  const slice = all.slice(page * CMS_PAGE_SIZE, (page + 1) * CMS_PAGE_SIZE);
  const loadOfRow = cmsLoadLabeller(all);
  const rows = [];
  for (const s of slice) {
    const icon = s.catalog_size === 'Big' ? '📘' : '📗';
    // CAT-L1 — one line per ROW, with its load where its design + size + place has a named load.
    const load = loadOfRow(s);
    const label = `${icon} ${s.design} ${s.catalog_size} · ${s.warehouse}${load ? ` · ${load}` : ''} — ${s.in_office_qty} in`;
    rows.push([{ text: label, callback_data: cmsRowData('e', s) }]);
  }

  const nav = [];
  if (page > 0) nav.push({ text: '⬅️ Prev', callback_data: `cms:pg:${page - 1}` });
  if (page < totalPages - 1) nav.push({ text: 'Next ➡️', callback_data: `cms:pg:${page + 1}` });
  if (nav.length) rows.push(nav);
  rows.push([{ text: '➕ Add new', callback_data: 'cms:add' }]);
  rows.push([{ text: '◀️ Back', callback_data: 'cms:back' }]);

  await editOrSend(bot, chatId, messageId,
    `📋 *Catalog Stock* — ${all.length} entries, page ${page + 1}/${totalPages}\n\nTap an entry to view details or adjust quantity.`,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/**
 * CAT-L1 — how the admin's tool names the load of a row: '' when its
 * design + size + place holds earlier stock alone (the screens read as they
 * always did), else `05-Dec-2026` (with `· R-4F72` where two loads of it
 * share a date) or `earlier stock`.
 * @param {Array<object>} all the stock rows
 * @returns {(row: object) => string}
 */
function cmsLoadLabeller(all) {
  const groups = new Map();
  for (const r of all || []) {
    const k = placeKeyOf(r.design, r.catalog_size, r.warehouse);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(loadOf(r));
  }
  const labellers = new Map();
  return (row) => {
    const k = placeKeyOf(row.design, row.catalog_size, row.warehouse);
    const loads = groups.get(k) || [loadOf(row)];
    if (!loads.some((l) => l)) return '';
    if (!labellers.has(k)) labellers.set(k, loadLabels(loads));
    return labellers.get(k)(loadOf(row));
  };
}

/** The fingerprint of a row's key (design + size + place + load): 8 hex characters. */
const cmsRowFp = (row) => fingerprint(keyOf(row.design, row.catalog_size, row.warehouse, loadOf(row)), 8);

/**
 * CAT-L1 — a button that changes ONE row names that row: its sheet row
 * number and a fingerprint of its key, checked on a fresh read before
 * anything is written (`cms:e|a|sq:…`). It fits in a button whatever the
 * names are, and a row that moved in the sheet is never mistaken for
 * another.
 * @param {'e'|'sq'|string} kind `e` the card, `sq` set exact, `a:<±n>` adjust
 */
const cmsRowData = (kind, row) => `cms:${kind}:${row.rowIndex}:${cmsRowFp(row)}`;

const CMS_MOVED = Symbol('catalogue stock row moved');
const CMS_MOVED_TEXT = '⚠️ The sheet changed. Open the list again. Nothing was changed.';
const CMS_LIST_ROW = [{ text: '📋 View stock', callback_data: 'cms:list' }];

/** The row at `rowIndex` when it still carries the key `fp` names, else null. */
function rowAt(all, rowIndex, fp) {
  const row = (all || []).find((r) => r.rowIndex === rowIndex) || null;
  return row && cmsRowFp(row) === fp ? row : null;
}

/** `cms:a:+5:12:abcd1234` → { delta: 5, rowIndex: 12, fp } ; `cms:e:12:fp` / `cms:sq:12:fp` → { rowIndex, fp }. */
function parseCmsRowData(data) {
  const parts = String(data).split(':');
  if (parts[1] === 'a') return { delta: parseInt(parts[2], 10), rowIndex: parseInt(parts[3], 10), fp: parts[4] || '' };
  return { rowIndex: parseInt(parts[2], 10), fp: parts[3] || '' };
}

/** The two rows of one key, for the card of neither. */
async function drawCmsDoubled(bot, chatId, messageId, design, catalogSize, warehouse, held) {
  const lines = [...held].sort((a, b) => a.rowIndex - b.rowIndex)
    .map((r) => `• row ${r.rowIndex}: ${r.in_office_qty} in office · ${r.with_customers_qty} with customers · ${r.with_marketers_qty} with marketers`);
  await editOrSend(bot, chatId, messageId,
    `⚠️ ${design} ${catalogSize} · 🏭 ${warehouse}\n\n`
    + `The CatalogStock sheet holds this design, size and place in ${held.length} rows (${rowNumbers(held)}):\n${lines.join('\n')}\n\n`
    + `${MAKE_ONE} Until then the bot changes neither.`,
    { reply_markup: { inline_keyboard: [[{ text: '◀️ Back to list', callback_data: 'cms:list' }]] } });
}

/** The card of one row: its numbers, its load, and the buttons that change THIS row. */
async function drawCmsCard(bot, chatId, messageId, entry, all) {
  const { design, catalog_size: catalogSize, warehouse } = entry;
  const icon = catalogSize === 'Big' ? '📘' : '📗';
  const total = entry.in_office_qty + entry.with_customers_qty + entry.with_marketers_qty;
  const load = cmsLoadLabeller(all)(entry);
  const text = `${icon} *${design} — ${catalogSize}*\n🏭 ${warehouse}\n` +
    (load ? `🗂 Load: ${mdEscape(load)}\n` : '') + '\n' +
    `📦 In office: *${entry.in_office_qty}*\n` +
    `👤 With customers: *${entry.with_customers_qty}*\n` +
    `🧑‍💼 With marketers: *${entry.with_marketers_qty}*\n` +
    `━━━━━━━━━━━━━━\n` +
    `Total: *${total}*`;

  const rows = [
    [
      { text: '➕ Add +5', callback_data: cmsRowData('a:+5', entry) },
      { text: '➕ Add +10', callback_data: cmsRowData('a:+10', entry) },
      { text: '➕ Add +20', callback_data: cmsRowData('a:+20', entry) },
    ],
    [
      { text: '➖ Remove -1', callback_data: cmsRowData('a:-1', entry) },
      { text: '➖ Remove -5', callback_data: cmsRowData('a:-5', entry) },
    ],
    [{ text: '✏️ Set exact quantity', callback_data: cmsRowData('sq', entry) }],
    [{ text: '◀️ Back to list', callback_data: 'cms:list' }],
  ];

  await editOrSend(bot, chatId, messageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/**
 * The card of a row named by design + size + place: a button of a card
 * drawn before loads (`cms:edit:…`). Such a card was always about the
 * earlier-stock row, and only that row is shown for it.
 */
async function showCmsEditEntry(bot, chatId, userId, design, catalogSize, warehouse, messageId) {
  const all = await catalogStockRepo.getAll();
  const held = rowsOf(all, design, catalogSize, warehouse, '');
  if (held.length > 1) {
    // Two rows of one design + size + place: the card of neither. The tool
    // must not show one row's numbers and offer buttons that change another.
    await drawCmsDoubled(bot, chatId, messageId, design, catalogSize, warehouse, held);
    return;
  }
  const entry = held[0] || null;
  if (!entry) {
    await bot.sendMessage(chatId, `⚠️ Stock entry not found for ${design} ${catalogSize} at ${warehouse}.`);
    return;
  }
  await drawCmsCard(bot, chatId, messageId, entry, all);
}

/**
 * CAT-L1 — the card of the row a button names (`cms:e:<row>:<fp>`), on a
 * fresh read. A row that moved, or a key that changed, shows nothing and
 * says so.
 */
async function showCmsRow(bot, chatId, rowIndex, fp, messageId) {
  let all;
  try { catalogStockRepo.invalidateCache(); all = await catalogStockRepo.getAllStrict(); } catch (_) {
    await bot.sendMessage(chatId, CMS_UNREAD_TEXT.replace('so nothing was changed', 'so nothing is shown'));
    return;
  }
  const entry = rowAt(all, rowIndex, fp);
  if (!entry) {
    await bot.sendMessage(chatId, CMS_MOVED_TEXT, { reply_markup: { inline_keyboard: [CMS_LIST_ROW] } });
    return;
  }
  const held = rowsOf(all, entry.design, entry.catalog_size, entry.warehouse, loadOf(entry));
  if (held.length > 1) { await drawCmsDoubled(bot, chatId, messageId, entry.design, entry.catalog_size, entry.warehouse, held); return; }
  await drawCmsCard(bot, chatId, messageId, entry, all);
}

/**
 * CAT-L1 — change the numbers of the ONE row a button or a typed step
 * names (`rowIndex` + `fp`), inside the catalogue lock on a fresh read.
 * @param {(row: object) => number} inOffice the new in-office number
 * @returns {Promise<object|symbol>} the row as it was, or CMS_UNREAD / CMS_MOVED / CMS_DOUBLED
 */
async function changeCmsRow(rowIndex, fp, inOffice, twinsOut) {
  return withCatalogueLock(async () => {
    let all;
    try { catalogStockRepo.invalidateCache(); all = await catalogStockRepo.getAllStrict(); } catch (_) { return CMS_UNREAD; }
    const row = rowAt(all, rowIndex, fp);
    if (!row) return CMS_MOVED;
    const held = rowsOf(all, row.design, row.catalog_size, row.warehouse, loadOf(row));
    if (held.length > 1) { twinsOut.push(...held); return CMS_DOUBLED; }
    await catalogStockRepo.updateQty(row.rowIndex, inOffice(row), row.with_customers_qty, row.with_marketers_qty);
    catalogStockRepo.invalidateCache();
    return row;
  });
}

async function showCmsSummary(bot, chatId, userId, messageId) {
  let all = [];
  try { all = await catalogStockRepo.getAll(); } catch (_) {}

  if (!all.length) {
    await editOrSend(bot, chatId, messageId,
      '📊 *Stock Summary*\n\n_No catalog stock entries yet._',
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '◀️ Back', callback_data: 'cms:back' }]] } });
    return;
  }

  const warehouses = [...new Set(all.map((s) => s.warehouse))].sort();
  const loadOfRow = cmsLoadLabeller(all);
  const designs = [...new Set(all.map((s) => s.design))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  let totalInOffice = 0, totalWithCust = 0, totalWithMkt = 0;
  for (const s of all) {
    totalInOffice += s.in_office_qty;
    totalWithCust += s.with_customers_qty;
    totalWithMkt += s.with_marketers_qty;
  }

  let text = `📊 *Catalog Stock Summary*\n\n` +
    `*Overall*\n` +
    `  📦 In office: *${totalInOffice}*\n` +
    `  👤 With customers: *${totalWithCust}*\n` +
    `  🧑‍💼 With marketers: *${totalWithMkt}*\n` +
    `  Total: *${totalInOffice + totalWithCust + totalWithMkt}*\n` +
    `  Designs: *${designs.length}* · Warehouses: *${warehouses.length}*\n`;

  for (const wh of warehouses) {
    const whStock = all.filter((s) => s.warehouse === wh);
    const whIn = whStock.reduce((s, r) => s + r.in_office_qty, 0);
    const whOut = whStock.reduce((s, r) => s + r.with_customers_qty + r.with_marketers_qty, 0);
    text += `\n🏭 *${wh}*: ${whIn} in office, ${whOut} out\n`;
    for (const s of whStock) {
      const icon = s.catalog_size === 'Big' ? '📘' : '📗';
      // CAT-L1 — a row of a named load (or beside one) says which load.
      const load = loadOfRow(s);
      text += `  ${icon} ${s.design} ${s.catalog_size}${load ? ` · ${mdEscape(load)}` : ''}: ${s.in_office_qty} in / ${s.with_customers_qty + s.with_marketers_qty} out\n`;
    }
  }

  await editOrSend(bot, chatId, messageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
      [{ text: '🔄 Refresh', callback_data: 'cms:summary' }],
      [{ text: '◀️ Back', callback_data: 'cms:back' }],
    ] } });
}

async function handleCmsCallback(bot, callbackQuery) {
  const data = callbackQuery.data || '';
  if (!data.startsWith('cms:')) return false;
  const uid = String(callbackQuery.from.id);
  const chatId = callbackQuery.message.chat.id;
  const messageId = callbackQuery.message.message_id;

  if (!config.access.adminIds.includes(uid)) {
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Admin only.' });
    return true;
  }

  await bot.answerCallbackQuery(callbackQuery.id);

  if (data === 'cms:back') {
    sessionStore.clear(uid);
    await showCmsMainMenu(bot, chatId, uid, messageId);
    return true;
  }
  if (data === 'cms:add') {
    await showCmsAddDesignPrompt(bot, chatId, uid, messageId);
    return true;
  }
  if (data === 'cms:adtype') {
    const s = sessionStore.get(uid);
    if (!s || s.type !== 'cms_add_flow') return true;
    s.step = 'design_typing';
    saveSession(uid, s);
    await editOrSend(bot, chatId, s.flowMessageId,
      '➕ *Add Catalog Stock*\n\nType the design number:',
      { parse_mode: 'Markdown' });
    return true;
  }
  if (data.startsWith('cms:adg:')) {
    const design = data.slice('cms:adg:'.length);
    // FIX-CMSSTALE: a design chip of an earlier Add card does nothing while
    // another screen's session is open (it wrote the design onto that
    // session and drew the Add over its card). With no session at all it
    // starts an Add, as it always has.
    const open = sessionStore.get(uid);
    if (open && !isCmsAdd(open)) return true;
    const s = open || { type: 'cms_add_flow', addId: newCmsAddId() };
    s.design = design;
    saveSession(uid, s);
    await showCmsAddSizePicker(bot, chatId, uid);
    return true;
  }
  if (data.startsWith('cms:asz:')) {
    const size = data.slice('cms:asz:'.length);
    const s = sessionStore.get(uid);
    if (!isCmsAdd(s, ['design'])) return true;
    s.catalogSize = size;
    saveSession(uid, s);
    await showCmsAddWarehousePicker(bot, chatId, uid);
    return true;
  }
  if (data.startsWith('cms:awh:')) {
    const wh = data.slice('cms:awh:'.length);
    const s = sessionStore.get(uid);
    if (!isCmsAdd(s, ['design', 'catalogSize'])) return true;
    if (whReg().isIn(await whReg().removedSet('lenient'), wh)) { await showCmsAddWarehousePicker(bot, chatId, uid); return true; }
    s.warehouse = wh;
    saveSession(uid, s);
    await showCmsAddQuantityPicker(bot, chatId, uid);
    return true;
  }
  if (data.startsWith('cms:aqt:')) {
    const val = data.slice('cms:aqt:'.length);
    const s = sessionStore.get(uid);
    if (!isCmsAdd(s, ['design', 'catalogSize', 'warehouse'])) return true;
    if (val === '__custom__') {
      s.step = 'custom_qty';
      saveSession(uid, s);
      await editOrSend(bot, chatId, s.flowMessageId,
        `➕ *Add Catalog Stock*\n\n✓ Design: *${s.design}*\n✓ Size: *${s.catalogSize}*\n✓ Warehouse: *${s.warehouse}*\n\nType the quantity to add:`,
        { parse_mode: 'Markdown' });
      return true;
    }
    s.quantity = parseInt(val, 10);
    saveSession(uid, s);
    await submitCmsAdd(bot, chatId, uid);
    return true;
  }
  if (data.startsWith('cms:aback:')) {
    const target = data.slice('cms:aback:'.length);
    const s = sessionStore.get(uid);
    if (!s) { await showCmsMainMenu(bot, chatId, uid, messageId); return true; }
    // FIX-CMSSTALE: a ◀️ Back of an earlier Add card does nothing while another
    // screen's session is open, or for a step this Add has not reached (it set
    // that session's step and drew the Add's picker over its card; Back to the
    // design step closed it).
    const reached = { design: [], size: ['design'], warehouse: ['design', 'catalogSize'] }[target];
    if (!reached || !isCmsAdd(s, reached)) return true;
    if (target === 'design') { await showCmsAddDesignPrompt(bot, chatId, uid, s.flowMessageId); }
    else if (target === 'size') { await showCmsAddSizePicker(bot, chatId, uid); }
    else if (target === 'warehouse') { await showCmsAddWarehousePicker(bot, chatId, uid); }
    return true;
  }
  if (data === 'cms:list') {
    await showCmsStockList(bot, chatId, uid, 0, messageId);
    return true;
  }
  if (data.startsWith('cms:pg:')) {
    const page = parseInt(data.slice('cms:pg:'.length), 10) || 0;
    await showCmsStockList(bot, chatId, uid, page, messageId);
    return true;
  }
  // CAT-L1 — the buttons that name ONE row: `cms:e|sq|a:…:<row>:<fp>`.
  if (data.startsWith('cms:e:')) {
    const { rowIndex, fp } = parseCmsRowData(data);
    if (!Number.isInteger(rowIndex) || !fp) return true;
    await showCmsRow(bot, chatId, rowIndex, fp, messageId);
    return true;
  }
  if (data.startsWith('cms:a:')) {
    const { delta, rowIndex, fp } = parseCmsRowData(data);
    if (!delta || !Number.isInteger(rowIndex) || !fp) return true;
    const twins = [];
    const entry = await changeCmsRow(rowIndex, fp, (row) => Math.max(0, row.in_office_qty + delta), twins);
    if (entry === CMS_UNREAD) { await bot.sendMessage(chatId, CMS_UNREAD_TEXT); return true; }
    if (entry === CMS_MOVED) { await bot.sendMessage(chatId, CMS_MOVED_TEXT, { reply_markup: { inline_keyboard: [CMS_LIST_ROW] } }); return true; }
    if (entry === CMS_DOUBLED) { await bot.sendMessage(chatId, cmsDoubledText(twins[0].design, twins[0].catalog_size, twins[0].warehouse, twins)); return true; }
    // The row's key is unchanged by a number, so its fingerprint still names it.
    await showCmsRow(bot, chatId, rowIndex, fp, messageId);
    return true;
  }
  if (data.startsWith('cms:sq:')) {
    const { rowIndex, fp } = parseCmsRowData(data);
    if (!Number.isInteger(rowIndex) || !fp) return true;
    let all;
    try { catalogStockRepo.invalidateCache(); all = await catalogStockRepo.getAllStrict(); } catch (_) { await bot.sendMessage(chatId, CMS_UNREAD_TEXT); return true; }
    const row = rowAt(all, rowIndex, fp);
    if (!row) { await bot.sendMessage(chatId, CMS_MOVED_TEXT, { reply_markup: { inline_keyboard: [CMS_LIST_ROW] } }); return true; }
    const load = cmsLoadLabeller(all)(row);
    const s = { type: 'cms_setqt_flow', step: 'set_qty', rowIndex, fp, design: row.design, catalogSize: row.catalog_size, warehouse: row.warehouse, loadText: load, flowMessageId: messageId };
    saveSession(uid, s);
    await editOrSend(bot, chatId, messageId,
      `✏️ *Set Quantity*\n\n${row.design} ${row.catalog_size} at ${row.warehouse}${load ? ` · ${mdEscape(load)}` : ''}\n\nType the new in-office quantity:`,
      { parse_mode: 'Markdown' });
    return true;
  }
  if (data.startsWith('cms:edit:')) {
    const parts = data.slice('cms:edit:'.length).split('|');
    if (parts.length >= 3) {
      await showCmsEditEntry(bot, chatId, uid, parts[0], parts[1], parts[2], messageId);
    }
    return true;
  }
  if (data.startsWith('cms:adj:')) {
    const rest = data.slice('cms:adj:'.length);
    const pipeIdx = rest.indexOf('|');
    if (pipeIdx < 0) return true;
    const delta = parseInt(rest.slice(0, pipeIdx), 10);
    const parts = rest.slice(pipeIdx + 1).split('|');
    if (parts.length < 3 || !delta) return true;
    const [design, catalogSize, warehouse] = parts;
    // CAT-E1 — inside the ONE catalogue lock, on a fresh read (see submitCmsAdd).
    let twins = [];
    const entry = await withCatalogueLock(async () => {
      let held;
      try { held = await catalogStockRepo.findAllFresh(design, catalogSize, warehouse, ''); } catch (_) { return CMS_UNREAD; }
      if (held.length > 1) { twins = held; return CMS_DOUBLED; }
      const row = held[0] || null;
      if (!row) return null;
      const newInOffice = Math.max(0, row.in_office_qty + delta);
      await catalogStockRepo.updateQty(row.rowIndex, newInOffice, row.with_customers_qty, row.with_marketers_qty);
      catalogStockRepo.invalidateCache();
      return row;
    });
    if (entry === CMS_UNREAD) { await bot.sendMessage(chatId, CMS_UNREAD_TEXT); return true; }
    if (entry === CMS_DOUBLED) { await bot.sendMessage(chatId, cmsDoubledText(design, catalogSize, warehouse, twins)); return true; }
    if (!entry) { await bot.sendMessage(chatId, '⚠️ Stock entry not found.'); return true; }
    await showCmsEditEntry(bot, chatId, uid, design, catalogSize, warehouse, messageId);
    return true;
  }
  if (data.startsWith('cms:setqt|')) {
    const parts = data.slice('cms:setqt|'.length).split('|');
    if (parts.length < 3) return true;
    const s = sessionStore.get(uid) || {};
    // A button of a card drawn before loads: the earlier-stock row, by its design, size and place.
    delete s.rowIndex; delete s.fp; delete s.loadText;
    s.type = 'cms_setqt_flow';
    s.step = 'set_qty';
    s.design = parts[0];
    s.catalogSize = parts[1];
    s.warehouse = parts[2];
    s.flowMessageId = messageId;
    saveSession(uid, s);
    await editOrSend(bot, chatId, messageId,
      `✏️ *Set Quantity*\n\n${parts[0]} ${parts[1]} at ${parts[2]}\n\nType the new in-office quantity:`,
      { parse_mode: 'Markdown' });
    return true;
  }
  if (data === 'cms:summary') {
    catalogStockRepo.invalidateCache();
    await showCmsSummary(bot, chatId, uid, messageId);
    return true;
  }

  return true;
}

function handleCmsTextStep(bot, chatId, userId, text) {
  return _handleCmsText(bot, chatId, userId, text);
}

async function _handleCmsText(bot, chatId, userId, text) {
  const session = sessionStore.get(userId);
  if (!session) return false;

  if (text.toLowerCase() === 'cancel') {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '❌ Cancelled.');
    return true;
  }

  if (session.type === 'cms_add_flow' && session.step === 'design_typing') {
    const d = text.trim();
    if (!d) { await bot.sendMessage(chatId, '⚠️ Enter a design number.'); return true; }
    session.design = d;
    saveSession(userId, session);
    await showCmsAddSizePicker(bot, chatId, userId);
    return true;
  }

  if (session.type === 'cms_add_flow' && session.step === 'custom_qty') {
    const qty = parseInt(text.trim(), 10);
    if (!qty || qty <= 0) { await bot.sendMessage(chatId, '⚠️ Enter a valid positive number.'); return true; }
    session.quantity = qty;
    saveSession(userId, session);
    await submitCmsAdd(bot, chatId, userId);
    return true;
  }

  if (session.type === 'cms_setqt_flow' && session.step === 'set_qty') {
    const qty = parseInt(text.trim(), 10);
    if (qty == null || qty < 0 || !Number.isFinite(qty)) {
      await bot.sendMessage(chatId, '⚠️ Enter a valid non-negative number.');
      return true;
    }
    // CAT-L1 — opened from a row's own button: that row and no other.
    if (Number.isInteger(session.rowIndex) && session.fp) {
      const twins = [];
      const entry = await changeCmsRow(session.rowIndex, session.fp, () => qty, twins);
      if (entry === CMS_UNREAD) { await bot.sendMessage(chatId, `${CMS_UNREAD_TEXT} Then type the number again.`); return true; }
      sessionStore.clear(userId);
      if (entry === CMS_MOVED) { await bot.sendMessage(chatId, CMS_MOVED_TEXT, { reply_markup: { inline_keyboard: [CMS_LIST_ROW] } }); return true; }
      if (entry === CMS_DOUBLED) {
        await bot.sendMessage(chatId, cmsDoubledText(session.design, session.catalogSize, session.warehouse, twins),
          { reply_markup: { inline_keyboard: [CMS_LIST_ROW] } });
        return true;
      }
      await bot.sendMessage(chatId,
        `✅ Updated *${session.design} ${session.catalogSize}* at *${session.warehouse}*${session.loadText ? ` · ${mdEscape(session.loadText)}` : ''} — in-office: *${qty}*`,
        { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
          [{ text: '📋 View stock', callback_data: 'cms:list' }],
          [{ text: '◀️ Back to menu', callback_data: 'cms:back' }],
        ] } });
      return true;
    }
    // CAT-E1 — inside the ONE catalogue lock, on a fresh read (see submitCmsAdd).
    let twins = [];
    const entry = await withCatalogueLock(async () => {
      let held;
      try { held = await catalogStockRepo.findAllFresh(session.design, session.catalogSize, session.warehouse, ''); } catch (_) { return CMS_UNREAD; }
      if (held.length > 1) { twins = held; return CMS_DOUBLED; }
      const row = held[0] || null;
      if (!row) return null;
      await catalogStockRepo.updateQty(row.rowIndex, qty, row.with_customers_qty, row.with_marketers_qty);
      catalogStockRepo.invalidateCache();
      return row;
    });
    // The step stays open: the number can be typed again.
    if (entry === CMS_UNREAD) { await bot.sendMessage(chatId, `${CMS_UNREAD_TEXT} Then type the number again.`); return true; }
    // Nothing a typed number can do here: the step is closed and the rows are named.
    if (entry === CMS_DOUBLED) {
      sessionStore.clear(userId);
      await bot.sendMessage(chatId, cmsDoubledText(session.design, session.catalogSize, session.warehouse, twins),
        { reply_markup: { inline_keyboard: [[{ text: '📋 View stock', callback_data: 'cms:list' }]] } });
      return true;
    }
    if (!entry) { await bot.sendMessage(chatId, '⚠️ Stock entry not found.'); sessionStore.clear(userId); return true; }
    sessionStore.clear(userId);
    await bot.sendMessage(chatId,
      `✅ Updated *${session.design} ${session.catalogSize}* at *${session.warehouse}* — in-office: *${qty}*`,
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
        [{ text: '📋 View stock', callback_data: 'cms:list' }],
        [{ text: '◀️ Back to menu', callback_data: 'cms:back' }],
      ] } });
    return true;
  }

  return false;
}

module.exports = {
  startSupplyCatalogFlow,
  startLoanCatalogFlow,
  startReturnCatalogFlow,
  startRegisterMarketerFlow,
  startCatalogTracker,
  startManageCatalogStock,
  handleCatalogFlowCallback,
  handleCatalogFlowTextStep,
  handleCatalogFlowPhotoStep,
  handleCmsCallback,
  handleCmsTextStep,
};
