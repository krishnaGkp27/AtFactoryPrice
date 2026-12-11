'use strict';

/**
 * src/flows/drivePhotosFlow.js — DRV-1 📥 PHOTOS FROM DRIVE (owner, 11-Dec-2026).
 *
 * "The Telegram bot will keep on giving me the picture, the numbers, and the
 * colour name … and I will keep on approving as the first admin finalizing
 * both number and name of shade." (specs/DRV-1_PHOTOS_FROM_DRIVE.md)
 *
 * A second way INTO the existing catalogue-photo approval, never a second
 * approval. An admin opens the door; the bot lists ONE Drive folder (Settings
 * CATALOG_PHOTO_DRIVE_FOLDER, read-only), and hands its pictures over one at
 * a time with the design (from the file name), the container (from stock) and
 * the shades the reader proposes. The admin corrects them and taps ✅ Send for
 * approval: from there everything is the existing 📷 Upload Product Photo
 * path — a `pending` DesignAssets row, one `design_asset_upload` request
 * through approvalGate.raise, the photo and the card to every other admin.
 *
 * Rules kept here:
 *   - admins only (D1): every tap and every typed line re-checks;
 *   - one live card: a tap on an older card is answered "out of date" and
 *     loses its buttons;
 *   - one thing at a time per person ({@link inTurn}); a second ✅ Send while
 *     the first is being handled answers "Already being sent." (busy flag);
 *   - a failed read (Settings, stock, DesignAssets, Drive) is never an empty
 *     result: it draws a card with 🔄 Try again;
 *   - the reader is given a shrunk copy with no metadata (D8); the session
 *     keeps only the CURRENT picture, normalised (no metadata either);
 *   - card texts are plain text; the one HTML prompt escapes its values.
 *
 * Callbacks `dpi:` (session-bound, all under 64 bytes): home · go · send ·
 * fix · whole · dz · ct · ct:<i> · ct:all · ct:g · md:a · md:r · skip · stop ·
 * fold · retry · back · close · noop.
 */

const crypto = require('crypto');
const sessionStore = require('../utils/sessionStore');
const mutex = require('../utils/asyncMutex');
const logger = require('../utils/logger');
const navGuard = require('../utils/navGuard');
const { editOrSend, isNotModified } = require('../utils/telegramUI');
const auth = require('../middlewares/auth');
const shadeList = require('../utils/shadeList');
const imageOverlay = require('../utils/imageOverlay');
const dp = require('../services/drivePhotos');
const designAssetsService = require('../services/designAssetsService');
const driveRead = require('../repositories/driveReadClient');
const inventoryRepository = require('../repositories/inventoryRepository');
const designAssetsRepo = require('../repositories/designAssetsRepository');
const settingsRepository = require('../repositories/settingsRepository');
const auditLogRepository = require('../repositories/auditLogRepository');
const colorDetector = require('../ai/colorDetector');

const SESSION_TYPE = 'drive_photos_flow';
const NS = dp.NS;
const SETTING = 'CATALOG_PHOTO_DRIVE_FOLDER';
const TTL_MS = 60 * 60 * 1000;
const TYPED_STEPS = new Set(['fix', 'whole', 'design', 'folder']);
const RISK_REASON = 'Product-photo asset must be approved before it appears to consumers.';
const OUT_OF_DATE = 'This card is out of date.';

const isAdmin = (userId) => auth.isAdmin(String(userId));
/** One thing at a time per person: a tap or a typed line is finished before the next begins. */
const inTurn = (userId, fn) => mutex.runExclusive(`dpi:${userId}`, fn);

/* ── session ───────────────────────────────────────────────────────── */

function mine(userId) {
  const s = sessionStore.get(String(userId));
  return s && s.type === SESSION_TYPE ? s : null;
}

/** Save the session, keeping the janitor's view of its messages current. */
function save(userId, s) {
  s.flowMessageId = s.liveId || null;
  s.auxMsgIds = s.promptId ? [s.promptId] : [];
  sessionStore.set(String(userId), s);
}

function newSession(chatId, liveId) {
  return {
    type: SESSION_TYPE, step: 'home', ttlMs: TTL_MS, chatId: String(chatId),
    liveId: liveId || null, liveKind: 'text', promptId: null,
    folderId: '', folderName: '', queue: [], index: 0, sent: 0, skipped: 0,
    run: false, cur: null, buf: null, sending: false,
  };
}

function endSession(userId, outcome = 'cancelled') {
  if (mine(userId)) sessionStore.clear(String(userId), outcome);
}

/* ── small Telegram helpers ────────────────────────────────────────── */

async function stripButtons(bot, chatId, messageId) {
  if (!messageId) return;
  try { await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }); } catch (_) { /* gone or unchanged */ }
}

/** Take a message down; when Telegram refuses (older than 48 h), at least its buttons. */
async function retire(bot, chatId, messageId) {
  if (!messageId) return;
  try { await bot.deleteMessage(chatId, messageId); } catch (_) { await stripButtons(bot, chatId, messageId); }
}

async function dropPrompt(bot, chatId, s) {
  if (s.promptId) {
    const id = s.promptId;
    s.promptId = null;
    try { await bot.deleteMessage(chatId, id); } catch (_) { await stripButtons(bot, chatId, id); }
  }
}

/** Draw a text card in place of `messageId` (else a new message); it becomes the live card. */
async function drawText(bot, chatId, userId, s, messageId, card) {
  const sent = await editOrSend(bot, chatId, messageId, card.text, { reply_markup: card.keyboard });
  const id = sent && typeof sent === 'object' && sent.message_id ? sent.message_id : messageId;
  if (messageId && id && Number(id) !== Number(messageId)) await retire(bot, chatId, messageId);
  s.liveId = id || null;
  s.liveKind = 'text';
  save(userId, s);
  return id;
}

/** A transient status line (never a flow screen: no menu footer). */
async function statusLine(bot, chatId, messageId, text) {
  const raw = navGuard.unwrap(bot);
  if (messageId) {
    try { await raw.editMessageText(text, { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }); return messageId; } catch (e) {
      if (isNotModified(e)) return messageId;
    }
  }
  try { const m = await raw.sendMessage(chatId, text); return m && m.message_id; } catch (_) { return null; }
}

/* ── reading the records ───────────────────────────────────────────── */

/** Stock and DesignAssets, both strict (a failed read throws, never an empty list). */
async function loadRecords() {
  const [inv, assets] = await Promise.all([inventoryRepository.getAll(), designAssetsRepo.getAllStrict()]);
  const seen = new Set();
  const designs = [];
  const batches = [];
  const seenB = new Set();
  for (const r of inv || []) {
    const d = String((r && r.design) || '').trim();
    if (d && !seen.has(dp.designKey(d))) { seen.add(dp.designKey(d)); designs.push(d); }
    const b = String((r && r.arrivalBatch) || '').trim();
    if (b && !seenB.has(b.toUpperCase())) { seenB.add(b.toUpperCase()); batches.push(b); }
  }
  return { inv: inv || [], assets: assets || [], designs, batches };
}

/** The design as the stock sheet spells it, or ''. */
function stockSpelling(designs, typed) {
  const k = dp.designKey(typed);
  if (!k) return '';
  return designs.find((d) => dp.designKey(d) === k) || '';
}

/** Rows that matter on the card later (container change, replace note). */
function slimAssets(assets) {
  return assets
    .filter((r) => r && (r.status === 'active' || r.status === 'pending'))
    .map((r) => ({ design: r.design, arrivalBatch: r.arrivalBatch || '', status: r.status, uploadedAt: r.uploadedAt || '', shades: r.shades || [] }));
}

/** How many pages are live for design + container ('' = Generic). */
function livePagesOf(s, design, container) {
  if (!design || container === null || container === undefined) return 0;
  const rows = (s.liveRows || []).filter((r) => r.status === 'active');
  const d = dp.designKey(design);
  const b = String(container || '').toUpperCase();
  return rows.filter((r) => dp.designKey(r.design) === d && String(r.arrivalBatch || '').toUpperCase() === b).length;
}

/** Other pictures of the same design still to do in this run, or waiting for approval. */
function otherPagesWaiting(s, design) {
  const d = dp.designKey(design);
  if (!d) return false;
  const later = (s.queue || []).slice(s.index + 1)
    .some((f) => dp.designKey(dp.parseFileName(f.name, s.designs || []).design) === d);
  const waiting = (s.liveRows || []).some((r) => r.status === 'pending' && dp.designKey(r.design) === d);
  return later || waiting;
}

/** The newest live photo's shades of a design (any container), or []. */
function earlierShades(assets, design) {
  const row = designAssetsRepo.pickActive(assets, design);
  return row && Array.isArray(row.shades) ? shadeList.clean(row.shades) : [];
}

/* ── home ──────────────────────────────────────────────────────────── */

async function homeCardFor(s) {
  let settings;
  try { settings = await settingsRepository.getAllStrict(); } catch (e) {
    logger.warn(`drivePhotosFlow: Settings could not be read: ${e.message}`);
    return { card: dp.recordsFailedCard(), step: 'home' };
  }
  const cell = String((settings && settings[SETTING]) == null ? '' : settings[SETTING]).trim();
  const email = driveRead.accountEmail();
  if (!cell) return { card: dp.noFolderCard(email), step: 'folder' };
  const folderId = driveRead.parseFolderRef(cell);
  if (!folderId) {
    return { card: dp.folderFailedCard('The folder setting is not a Drive folder link or id.', email), step: 'home' };
  }
  let info;
  let listing;
  try {
    info = await driveRead.folderInfo(folderId);
    listing = await driveRead.listFolder(folderId);
  } catch (e) {
    logger.warn(`drivePhotosFlow: the folder could not be read: ${e.message}`);
    return { card: dp.folderFailedCard(driveRead.explain(e), email), step: 'home' };
  }
  let assets;
  try { assets = await designAssetsRepo.getAllStrict(); await inventoryRepository.getAll(); } catch (e) {
    logger.warn(`drivePhotosFlow: the records could not be read: ${e.message}`);
    return { card: dp.recordsFailedCard(), step: 'home' };
  }
  const { pictures, unusable } = dp.splitListing(listing.files);
  const sent = dp.sentFileIds(assets);
  const toDo = pictures.filter((f) => !sent.has(f.id));
  s.folderId = info.id;
  s.folderName = info.name;
  s.queue = toDo.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.size }));
  return {
    card: dp.homeCard({
      folderName: info.name, pictures: pictures.length, alreadySent: pictures.length - toDo.length,
      toDo: toDo.length, reader: colorDetector.readerName(), unusable,
      subfolders: listing.subfolders, truncated: listing.truncated,
    }),
    step: 'home',
  };
}

async function showHome(bot, chatId, userId, messageId, { fresh = true } = {}) {
  let s = mine(userId);
  if (fresh || !s) s = newSession(chatId, messageId);
  s.run = false; s.cur = null; s.buf = null; s.index = 0; s.sent = 0; s.skipped = 0;
  const { card, step } = await homeCardFor(s);
  s.step = step;
  await drawText(bot, chatId, userId, s, messageId, card);
}

/**
 * The tile (`act:drive_photos`). Admins only.
 * @param {object} bot
 * @param {number|string} chatId
 * @param {number|string} userId
 * @param {number} [messageId] the menu message, drawn over
 */
async function start(bot, chatId, userId, messageId) {
  const id = String(userId);
  if (!isAdmin(id)) {
    await bot.sendMessage(chatId, '📥 Photos from Drive is for admins.');
    return;
  }
  await inTurn(id, async () => {
    const old = mine(id);
    if (old) {
      await dropPrompt(bot, chatId, old);
      if (old.liveId && Number(old.liveId) !== Number(messageId)) await retire(bot, chatId, old.liveId);
      endSession(id, 'cancelled');
    }
    await showHome(bot, chatId, id, messageId || null);
  });
}

/* ── one picture ───────────────────────────────────────────────────── */

function cardState(s) {
  const c = s.cur;
  return {
    design: c.design, page: c.page, index: s.index + 1, total: s.queue.length, fileName: c.fileName,
    container: c.container, shades: c.shades, source: c.source, confidence: c.confidence,
    livePages: c.livePages, mode: c.mode, otherPagesWaiting: c.otherPagesWaiting,
    picking: c.picking, pickList: c.pickList, notice: c.notice, alreadySent: c.alreadySent, sentRef: c.sentRef,
  };
}

/** Recompute what depends on design + container. */
function settle(s) {
  const c = s.cur;
  c.livePages = livePagesOf(s, c.design, c.container);
  if (!c.livePages) c.mode = 'add_page';
  c.otherPagesWaiting = otherPagesWaiting(s, c.design);
  if (c.design && (c.container === null || c.container === undefined) && !c.picking) c.pickList = c.containers.slice();
}

/** Redraw the live photo card's caption and buttons in place. */
async function redraw(bot, chatId, userId, s) {
  settle(s);
  const st = cardState(s);
  try {
    await bot.editMessageCaption(dp.cardCaption(st), { chat_id: chatId, message_id: s.liveId, reply_markup: dp.cardKeyboard(st) });
  } catch (e) {
    if (!isNotModified(e)) logger.warn(`drivePhotosFlow: card redraw refused: ${e.message}`);
  }
  save(userId, s);
}

/** The picture to show: stamped with the design top right, or plain when the design is not set. */
async function pictureFor(buf, design) {
  if (!design) return buf;
  try { return (await imageOverlay.stampDesignNumber(buf, design)).buffer; } catch (e) {
    logger.warn(`drivePhotosFlow: stamp failed for ${design}: ${e.message}`);
    return buf;
  }
}

/** Send the photo card of the current picture; the old live card is retired. Returns true when shown. */
async function sendCard(bot, chatId, userId, s) {
  settle(s);
  const st = cardState(s);
  const photo = await pictureFor(s.buf, s.cur.design);
  const old = s.liveId;
  let sent;
  try {
    sent = await bot.sendPhoto(chatId, photo, { caption: dp.cardCaption(st), reply_markup: dp.cardKeyboard(st) }, { filename: 'picture.jpg', contentType: 'image/jpeg' });
  } catch (e) {
    logger.warn(`drivePhotosFlow: the picture card was refused: ${e.message}`);
    return false;
  }
  const sizes = (sent && sent.photo) || [];
  s.cur.photoFileId = sizes.length ? sizes[sizes.length - 1].file_id : '';
  s.liveId = sent && sent.message_id;
  s.liveKind = 'photo';
  if (old && Number(old) !== Number(s.liveId)) await retire(bot, chatId, old);
  save(userId, s);
  return true;
}

/**
 * Fetch, read and show the picture at s.index (skipping one already sent
 * meanwhile). `statusId` is the transient "Fetching …" line, if any.
 */
async function showPicture(bot, chatId, userId, s, statusId) {
  s.step = 'card';
  for (;;) {
    if (s.index >= s.queue.length) { await finish(bot, chatId, userId, s, false, statusId); return; }
    const file = s.queue[s.index];
    const index = s.index + 1;
    const total = s.queue.length;
    const line = await statusLine(bot, chatId, statusId, dp.fetchingLine(index, total));
    statusId = line;
    if (line && s.liveKind === 'text' && Number(line) === Number(s.liveId)) s.liveId = null;
    let rec;
    try { rec = await loadRecords(); } catch (e) {
      logger.warn(`drivePhotosFlow: the records could not be read: ${e.message}`);
      await failOn(bot, chatId, userId, s, line, dp.recordsFailedCard({ inRun: true }));
      return;
    }
    if (dp.sentFileIds(rec.assets).has(file.id)) { s.index += 1; continue; } // sent meanwhile (another admin)
    let original;
    let buf;
    try {
      original = await driveRead.download(file.id, { maxBytes: dp.MAX_BYTES });
    } catch (e) {
      logger.warn(`drivePhotosFlow: download of ${file.id} failed: ${e.message}`);
      await failPicture(bot, chatId, userId, s, line, { index, total, fileName: file.name, reason: driveRead.explain(e), retry: e.kind !== 'too_large' });
      return;
    }
    try {
      buf = await imageOverlay.normalizePhoto(original);
    } catch (e) {
      logger.warn(`drivePhotosFlow: ${file.id} is not a readable picture: ${e.message}`);
      await failPicture(bot, chatId, userId, s, line, { index, total, fileName: file.name, reason: 'It is not a picture the bot can read.', retry: false });
      return;
    }
    s.designs = rec.designs;
    s.batches = rec.batches;
    s.liveRows = slimAssets(rec.assets);
    const parsed = dp.parseFileName(file.name, rec.designs);
    const containers = parsed.design ? dp.containersFor(parsed.design, rec.inv) : [];
    let shades = [];
    let source = 'none';
    let confidence = null;
    if (colorDetector.readerName()) {
      try {
        const small = await colorDetector.shrinkForReader(original);
        const got = await colorDetector.detectShadesFromPhoto(small, 'image/jpeg');
        if (got && Array.isArray(got.shades) && got.shades.length) {
          shades = shadeList.clean(got.shades);
          source = got.source === 'openai' ? 'openai' : 'claude';
          confidence = typeof got.confidence === 'number' ? got.confidence : null;
        }
      } catch (e) {
        logger.warn(`drivePhotosFlow: the reader could not read ${file.id}: ${e.message}`);
      }
    }
    // The original bytes (with the phone's position) are not kept: only `buf`, normalised, goes on the session.
    if (!shades.length && parsed.design && (parsed.page === null || parsed.page === 1)) {
      shades = earlierShades(rec.assets, parsed.design);
      if (shades.length) source = 'earlier';
    }
    s.buf = buf;
    s.cur = {
      fileId: file.id, fileName: file.name, design: parsed.design, page: parsed.page,
      containers, container: containers.length === 1 ? containers[0] : null,
      shades, source, confidence, mode: 'add_page', livePages: 0, otherPagesWaiting: false,
      picking: false, pickList: [], notice: '', alreadySent: false, sentRef: '', photoFileId: '',
    };
    s.step = 'card';
    const shown = await sendCard(bot, chatId, userId, s);
    if (!shown) {
      await failPicture(bot, chatId, userId, s, line, { index, total, fileName: file.name, reason: 'Telegram did not take the picture.', retry: true });
      return;
    }
    if (line && Number(line) !== Number(s.liveId)) await retire(bot, chatId, line);
    return;
  }
}

/** A read or a fetch failed during the run: its card is drawn on the status line and becomes the live card. */
async function failOn(bot, chatId, userId, s, line, card) {
  s.step = 'failed';
  s.cur = null;
  s.buf = null;
  const old = s.liveId;
  if (old && Number(old) !== Number(line)) await retire(bot, chatId, old);
  s.liveId = null;
  await drawText(bot, chatId, userId, s, line, card);
}

async function failPicture(bot, chatId, userId, s, line, p) {
  await failOn(bot, chatId, userId, s, line, dp.pictureFailedCard(p));
}

/** The run is over (all done, or ❌ Stop). */
async function finish(bot, chatId, userId, s, stopped, statusId) {
  await dropPrompt(bot, chatId, s);
  const card = dp.doneCard({ sent: s.sent, skipped: s.skipped, stopped });
  let at = statusId || null;
  if (!at && s.liveKind === 'text') at = s.liveId;
  else if (s.liveId && s.liveKind === 'photo' && !(s.cur && s.cur.sentRef)) await retire(bot, chatId, s.liveId);
  else if (s.liveId && s.liveKind === 'text' && at && Number(at) !== Number(s.liveId)) await retire(bot, chatId, s.liveId);
  endSession(userId, 'completed');
  await editOrSend(bot, chatId, at, card.text, { reply_markup: card.keyboard });
}

/** Move on to the next picture. */
async function next(bot, chatId, userId, s) {
  await dropPrompt(bot, chatId, s);
  s.index += 1;
  s.cur = null;
  s.buf = null;
  if (s.liveKind === 'photo') s.liveId = null; // the sent card stays as the record; a skipped one was retired
  save(userId, s);
  const status = s.index < s.queue.length ? await statusLine(bot, chatId, null, dp.fetchingLine(s.index + 1, s.queue.length)) : null;
  await showPicture(bot, chatId, userId, s, status);
}

/* ── ✅ Send (§4.5) ───────────────────────────────────────────────── */

async function sendForApproval(bot, chatId, userId, s) {
  const c = s.cur;
  if (!dp.sendable(cardState(s))) { await redraw(bot, chatId, userId, s); return; }
  s.sending = true;
  save(userId, s);
  const fail = async (notice) => {
    const now = mine(userId);
    if (now && now.cur === c) { now.sending = false; c.notice = notice; await redraw(bot, chatId, userId, now); }
  };
  try {
    // 1. Not already on a pending / active / replaced row (strict read).
    let assets;
    try { assets = await designAssetsRepo.getAllStrict(); } catch (e) {
      logger.warn(`drivePhotosFlow: DesignAssets could not be read at Send: ${e.message}`);
      await fail('⚠️ The records could not be read right now, so nothing was sent. Tap ✅ Send for approval again in a minute.');
      return;
    }
    if (dp.sentFileIds(assets).has(c.fileId)) {
      c.alreadySent = true;
      await fail('⚠️ This picture was already sent (it is waiting or live). Nothing was sent.');
      return;
    }
    const file = { id: c.fileId, name: c.fileName };
    const notes = dp.sourceNote(file);
    const container = c.container || '';
    const mode = c.mode === 'replace' ? 'replace' : 'add_page';
    // 2. The stamped and plain copies archived, as the existing door does.
    let staged;
    try {
      staged = await designAssetsService.stageUpload({ design: c.design, rawBuffer: s.buf, shades: c.shades, uploadedBy: userId, notes });
    } catch (e) {
      logger.error(`drivePhotosFlow: stageUpload failed: ${e.message}`);
      await fail(`⚠️ Nothing was sent: the photo could not be prepared (${e.message}).`);
      return;
    }
    // 3. The pending row, with the file id of the photo the admin saw.
    const requestId = crypto.randomUUID();
    try {
      await designAssetsService.persistPending({
        design: staged.design, productType: staged.productType, shadeCount: staged.shadeCount,
        shades: staged.shades, shadeNames: staged.shadeNames,
        rawDriveFileId: staged.rawDriveFileId, rawDriveUrl: staged.rawDriveUrl,
        labeledDriveFileId: staged.labeledDriveFileId, labeledDriveUrl: staged.labeledDriveUrl,
        telegramFileId: c.photoFileId || '', uploadedBy: staged.uploadedBy, uploadedAt: staged.uploadedAt,
        notes, arrivalBatch: container,
      }, requestId);
    } catch (e) {
      logger.error(`drivePhotosFlow: persistPending failed: ${e.message}`);
      await fail(`⚠️ Nothing was sent: the photo could not be saved (${e.message}).`);
      return;
    }
    // 4. The request, the same call shape as the existing door (guard: false —
    // the pending row is written under THIS id, so a tap must stay its own request).
    let raised;
    try {
      raised = await require('../services/approvalGate').raise({
        requestId, fresh: true, audit: false, guard: false,
        userId,
        actionJSON: {
          action: 'design_asset_upload',
          design: staged.design,
          productType: staged.productType,
          shadeCount: staged.shadeCount,
          shades: staged.shades,
          shadeNames: staged.shadeNames,
          labeledDriveUrl: staged.labeledDriveUrl,
          uploaderUserId: userId,
          arrivalBatch: container,
          catalogMode: mode,
          source: 'drive',
          driveFileId: c.fileId,
          driveFileName: c.fileName,
        },
        riskReason: RISK_REASON,
      });
    } catch (e) {
      raised = { ok: false, error: e };
    }
    if (!raised || !raised.ok) {
      logger.error(`drivePhotosFlow: raise failed for ${requestId}: ${raised && raised.error ? raised.error.message : 'refused'}`);
      try { await designAssetsService.rejectByApprovalRequestId(requestId, userId); } catch (e) {
        logger.error(`drivePhotosFlow: the pending row of ${requestId} could not be set inactive: ${e.message}`);
      }
      await fail('⚠️ Nothing was sent: the approval request could not be raised. Tap ✅ Send for approval again.');
      return;
    }
    const realId = raised.requestId || requestId;
    try {
      await auditLogRepository.append('approval_queued', { requestId: realId, action: 'design_asset_upload', design: staged.design, source: 'drive', driveFileId: c.fileId }, userId);
    } catch (e) { logger.warn(`drivePhotosFlow: audit failed: ${e.message}`); }
    // 5. The photo and the card to every other admin.
    try {
      const approvalCards = require('../services/approvalCards');
      const label = await approvalCards.resolveUserLabel(userId, bot);
      let summary = dp.summaryLine({ design: staged.design, container, page: c.page, shadeCount: staged.shadeCount, fileName: c.fileName });
      if (c.livePages) summary += mode === 'replace' ? ' — REPLACES the live photo' : ' — NEW PAGE, keeps the existing photo';
      await require('../events/approvalEvents').notifyAdminsApprovalRequest(
        bot, realId, label, summary, RISK_REASON, userId,
        c.photoFileId ? { previewPhoto: c.photoFileId, previewCaption: dp.previewCaption({ design: staged.design, container, page: c.page, shades: staged.shades }) } : {},
      );
    } catch (e) {
      logger.error(`drivePhotosFlow: ${realId} is queued, the admins were not messaged: ${e.message}`);
    }
    // 6. The card loses its buttons and says where it went.
    const now = mine(userId) || s;
    c.sentRef = require('../services/approvalCards').shortRequestRef(realId);
    c.notice = '';
    now.sending = false;
    now.sent += 1;
    try {
      await bot.editMessageCaption(dp.cardCaption(cardState(now)), { chat_id: chatId, message_id: now.liveId, reply_markup: { inline_keyboard: [] } });
    } catch (e) { logger.warn(`drivePhotosFlow: the sent card could not be redrawn: ${e.message}`); await stripButtons(bot, chatId, now.liveId); }
    // 7. The next picture.
    await next(bot, chatId, userId, now);
  } catch (e) {
    logger.error(`drivePhotosFlow: send failed: ${e.message}`);
    await fail('⚠️ Something went wrong; nothing more was done. Check 🛂 Approvals before sending again.');
  }
}

/* ── typed steps ───────────────────────────────────────────────────── */

async function showPrompt(bot, chatId, userId, s, kind, refusal) {
  const p = dp.promptCard(kind, { shades: s.cur ? s.cur.shades : [], email: driveRead.accountEmail(), refusal });
  const opts = { reply_markup: p.keyboard };
  if (p.parseMode) opts.parse_mode = p.parseMode;
  s.step = kind;
  if (kind === 'folder' && !s.run) {
    // From the home card: the card itself becomes the prompt.
    await dropPrompt(bot, chatId, s);
    const sent = await editOrSend(bot, chatId, s.liveId, p.text, opts);
    if (sent && sent.message_id && Number(sent.message_id) !== Number(s.liveId)) { await retire(bot, chatId, s.liveId); s.liveId = sent.message_id; }
    s.liveKind = 'text';
    save(userId, s);
    return;
  }
  if (s.promptId) {
    try {
      await bot.editMessageText(p.text, { chat_id: chatId, message_id: s.promptId, ...opts });
      save(userId, s);
      return;
    } catch (e) {
      if (isNotModified(e)) { save(userId, s); return; }
      await dropPrompt(bot, chatId, s);
    }
  }
  const m = await bot.sendMessage(chatId, p.text, opts);
  s.promptId = m && m.message_id;
  save(userId, s);
}

/** ⬅ Back to the picture (or to the home card from the folder prompt). */
async function backToCard(bot, chatId, userId, s) {
  await dropPrompt(bot, chatId, s);
  if (!s.run || !s.cur) {
    await showHome(bot, chatId, userId, s.liveKind === 'text' ? s.liveId : null, { fresh: false });
    return;
  }
  s.step = 'card';
  s.cur.picking = false;
  await redraw(bot, chatId, userId, s);
}

async function typedFolder(bot, chatId, userId, s, text) {
  const id = driveRead.parseFolderRef(text);
  if (!id) return 'That is not a Drive folder link. Send the link of the folder (it has /folders/ in it) or its id.';
  try {
    await driveRead.folderInfo(id);
    await driveRead.listFolder(id);
  } catch (e) {
    return `${driveRead.explain(e)} Nothing was saved.`;
  }
  try {
    await settingsRepository.set(SETTING, id);
  } catch (e) {
    logger.error(`drivePhotosFlow: the folder could not be saved: ${e.message}`);
    return 'The folder could not be saved just now. Nothing changed. Send the link again.';
  }
  try { await auditLogRepository.append('drive_photos_folder_set', { folderId: id }, userId); } catch (e) {
    logger.warn(`drivePhotosFlow: audit failed: ${e.message}`);
  }
  return '';
}

async function typedDesign(s, text) {
  let rec;
  try { rec = await loadRecords(); } catch (_) {
    return 'The stock sheet could not be read just now. Type the design again in a minute.';
  }
  const spelled = stockSpelling(rec.designs, text);
  if (!spelled) return `“${dp.cut(text, 40)}” is not a design in stock. Type the design number as the stock sheet writes it.`;
  const c = s.cur;
  s.designs = rec.designs;
  s.batches = rec.batches;
  s.liveRows = slimAssets(rec.assets);
  c.design = spelled;
  c.containers = dp.containersFor(spelled, rec.inv);
  c.container = c.containers.length === 1 ? c.containers[0] : null;
  c.mode = 'add_page';
  c.picking = false;
  c.pickList = [];
  c.notice = '';
  if (!c.shades.length && (c.page === null || c.page === 1)) {
    const earlier = earlierShades(rec.assets, spelled);
    if (earlier.length) { c.shades = earlier; c.source = 'earlier'; }
  }
  return '';
}

/**
 * A typed message. Returns true when the door took it: only while one of its
 * typed steps waits, in the door's own chat. Anything else is left to the
 * controller (false).
 */
async function handleText(bot, msg) {
  const userId = String(msg && msg.from && msg.from.id);
  const chatId = msg && msg.chat && msg.chat.id;
  const live = mine(userId);
  if (!live || String(chatId) !== String(live.chatId) || !TYPED_STEPS.has(live.step)) return false;
  const text = String(msg.text || '').trim();
  if (!text) return false;
  await inTurn(userId, async () => {
    const s = mine(userId);
    if (!s || !TYPED_STEPS.has(s.step)) {
      await bot.sendMessage(chatId, '📥 That arrived after the step was closed. Nothing was changed.');
      return;
    }
    if (!isAdmin(userId)) {
      await dropPrompt(bot, chatId, s);
      endSession(userId, 'cancelled');
      await bot.sendMessage(chatId, '📥 Photos from Drive is for admins.');
      return;
    }
    const removeTyped = async () => { try { await bot.deleteMessage(chatId, msg.message_id); } catch (_) { /* not allowed */ } };
    if (/^\/?cancel[.!]*$/i.test(text)) {
      await removeTyped();
      await backToCard(bot, chatId, userId, s);
      return;
    }
    const step = s.step;
    if (step === 'folder') {
      const refusal = await typedFolder(bot, chatId, userId, s, text);
      if (refusal) { await showPrompt(bot, chatId, userId, s, 'folder', refusal); return; }
      await removeTyped();
      await dropPrompt(bot, chatId, s);
      // The home card of the new folder, below the conversation.
      const old = s.liveId;
      endSession(userId, 'completed');
      await showHome(bot, chatId, userId, null);
      if (old) await retire(bot, chatId, old);
      return;
    }
    if (!s.cur) { await backToCard(bot, chatId, userId, s); return; }
    if (step === 'fix' || step === 'whole') {
      const res = step === 'fix' ? shadeList.applyFix(s.cur.shades, text) : shadeList.parseWhole(text);
      if (!res.ok) { await showPrompt(bot, chatId, userId, s, step, res.reason); return; }
      s.cur.shades = res.shades;
      if (step === 'whole' || s.cur.source === 'none' || s.cur.source === 'earlier') s.cur.source = 'typed';
      s.cur.notice = '';
      await removeTyped();
      await backToCard(bot, chatId, userId, s);
      return;
    }
    if (step === 'design') {
      const before = s.cur.design;
      const refusal = await typedDesign(s, text);
      if (refusal) { await showPrompt(bot, chatId, userId, s, 'design', refusal); return; }
      await removeTyped();
      await dropPrompt(bot, chatId, s);
      s.step = 'card';
      if (dp.designKey(before) === dp.designKey(s.cur.design)) { await redraw(bot, chatId, userId, s); return; }
      // A new design = a new stamp: a new photo card, the old one retired.
      if (!(await sendCard(bot, chatId, userId, s))) {
        s.cur.notice = '⚠️ The picture could not be drawn again. Try 🔢 Change design once more.';
        await redraw(bot, chatId, userId, s);
      }
    }
  }).catch(async (e) => {
    logger.error(`drivePhotosFlow.handleText failed for ${userId}: ${e.message}`);
    try { await bot.sendMessage(chatId, '⚠️ That could not be handled just now. Nothing was sent.'); } catch (_) { /* ignore */ }
  });
  return true;
}

/* ── taps ──────────────────────────────────────────────────────────── */

async function onCardTap(bot, chatId, userId, s, op) {
  const c = s.cur;
  if (op === 'send') { await dropPrompt(bot, chatId, s); s.step = 'card'; await sendForApproval(bot, chatId, userId, s); return; }
  if (op === 'fix' || op === 'whole') { await showPrompt(bot, chatId, userId, s, op); return; }
  if (op === 'dz') { await showPrompt(bot, chatId, userId, s, 'design'); return; }
  await dropPrompt(bot, chatId, s);
  s.step = 'card';
  if (op === 'ct') {
    if (!c.design) { c.notice = '⚠️ Set the design first: tap 🔢 Change design.'; await redraw(bot, chatId, userId, s); return; }
    c.picking = true;
    c.pickList = c.containers.slice();
    c.notice = '';
    await redraw(bot, chatId, userId, s);
    return;
  }
  if (op === 'ct:all') {
    c.picking = true;
    c.pickList = (s.batches || []).slice();
    await redraw(bot, chatId, userId, s);
    return;
  }
  if (op === 'ct:g' || /^ct:\d+$/.test(op)) {
    if (op === 'ct:g') c.container = '';
    else {
      const pick = (c.pickList || [])[Number(op.slice(3))];
      if (pick === undefined) { await redraw(bot, chatId, userId, s); return; }
      c.container = pick;
    }
    c.picking = false;
    c.pickList = [];
    c.mode = 'add_page';
    c.notice = '';
    await redraw(bot, chatId, userId, s);
    return;
  }
  if (op === 'md:a' || op === 'md:r') { c.mode = op === 'md:r' ? 'replace' : 'add_page'; await redraw(bot, chatId, userId, s); return; }
  if (op === 'back') { c.picking = false; await redraw(bot, chatId, userId, s); return; }
  await redraw(bot, chatId, userId, s);
}

/**
 * Every `dpi:` tap.
 * @returns {Promise<boolean>} true when it was this door's
 */
async function handleCallback(bot, query) {
  const data = String((query && query.data) || '');
  if (!data.startsWith(`${NS}:`)) return false;
  const op = data.slice(NS.length + 1);
  const userId = String(query.from.id);
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const tapped = query.message && query.message.message_id;
  let answered = false;
  const answer = async (text, alert = false) => {
    if (answered) return;
    answered = true;
    try { await bot.answerCallbackQuery(query.id, text ? { text, ...(alert ? { show_alert: true } : {}) } : undefined); } catch (_) { /* stale */ }
  };
  if (op === 'noop') { await answer(); return true; }
  if (!isAdmin(userId)) {
    await answer('Admins only.', true);
    endSession(userId, 'cancelled');
    await stripButtons(bot, chatId, tapped);
    return true;
  }
  // A second ✅ Send while the first is being handled: nothing is written.
  const pre = mine(userId);
  if (op === 'send' && pre && pre.sending) { await answer('Already being sent.'); return true; }
  try {
    await inTurn(userId, async () => {
      if (op === 'home') {
        await answer();
        const old = mine(userId);
        if (old) {
          await dropPrompt(bot, chatId, old);
          if (old.liveId && Number(old.liveId) !== Number(tapped) && !(old.liveKind === 'photo' && old.cur && old.cur.sentRef)) await retire(bot, chatId, old.liveId);
          endSession(userId, 'cancelled');
        }
        await showHome(bot, chatId, userId, tapped);
        return;
      }
      if (op === 'close') {
        await answer();
        const old = mine(userId);
        if (old) {
          await dropPrompt(bot, chatId, old);
          if (old.liveId && Number(old.liveId) !== Number(tapped) && old.liveKind === 'photo' && !(old.cur && old.cur.sentRef)) await retire(bot, chatId, old.liveId);
          endSession(userId, 'cancelled');
        }
        await retire(bot, chatId, tapped);
        return;
      }
      const s = mine(userId);
      const live = s && String(s.chatId) === String(chatId)
        && ((s.liveId && Number(tapped) === Number(s.liveId)) || (s.promptId && Number(tapped) === Number(s.promptId) && op === 'back'));
      if (!live) {
        await answer(OUT_OF_DATE);
        await stripButtons(bot, chatId, tapped);
        return;
      }
      if (op === 'send' && s.sending) { await answer('Already being sent.'); return; }
      // Long work may follow (a download, the reader): the tap is answered first.
      await answer();
      if (op === 'back') { await backToCard(bot, chatId, userId, s); return; }
      if (op === 'stop') { await finish(bot, chatId, userId, s, true, null); return; }
      if (op === 'fold' && !s.run) { await showPrompt(bot, chatId, userId, s, 'folder'); return; }
      if (op === 'go' && !s.run && s.step === 'home' && s.queue.length) {
        s.run = true;
        s.index = 0; s.sent = 0; s.skipped = 0;
        const status = await statusLine(bot, chatId, s.liveId, dp.fetchingLine(1, s.queue.length));
        if (Number(status) === Number(s.liveId)) s.liveId = null;
        save(userId, s);
        await showPicture(bot, chatId, userId, s, status);
        return;
      }
      if (op === 'retry') {
        if (!s.run) { await showHome(bot, chatId, userId, s.liveId, { fresh: false }); return; }
        if (s.step === 'failed') {
          const status = await statusLine(bot, chatId, s.liveId, dp.fetchingLine(s.index + 1, s.queue.length));
          if (Number(status) === Number(s.liveId)) s.liveId = null;
          save(userId, s);
          await showPicture(bot, chatId, userId, s, status);
          return;
        }
      }
      if (op === 'skip' && s.run) {
        s.skipped += 1;
        if (s.liveId) { await retire(bot, chatId, s.liveId); s.liveId = null; }
        await next(bot, chatId, userId, s);
        return;
      }
      if (s.run && s.cur && !s.cur.sentRef) { await onCardTap(bot, chatId, userId, s, op); return; }
      // A tap that does not fit where the session is: redraw it.
      if (!s.run) await showHome(bot, chatId, userId, s.liveId, { fresh: false });
    });
  } catch (e) {
    logger.error(`drivePhotosFlow.handleCallback ${data} failed for ${userId}: ${e.message}`);
    await answer('Something went wrong — try again.', true);
    const s = mine(userId);
    if (s && s.sending) { s.sending = false; save(userId, s); }
  }
  return true;
}

module.exports = {
  SESSION_TYPE,
  start,
  handleCallback,
  handleText,
  _internals: { NS, SETTING, loadRecords, stockSpelling, livePagesOf, cardState },
};
