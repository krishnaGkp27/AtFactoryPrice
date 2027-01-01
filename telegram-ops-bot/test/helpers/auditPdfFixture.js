'use strict';

/**
 * AUD-P1 — the shared fixture of the audit's final-PDF tests: the REAL
 * controller, the REAL StockTakes and Settings repositories over in-memory
 * sheets, a recording bot that refuses what Telegram refuses, and helpers
 * that speak the way a person does (tap this label, send this file).
 *
 * Set process.env.ADMIN_IDS / EMPLOYEE_IDS before requiring this file.
 */

const path = require('path');
const assert = require('node:assert/strict');
const { createFakeBot } = require('./fakeBot');
const { createFakeSheets } = require('./fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('./controllerHarness');
const { strict } = require('./telegramMarkdown');

const src = (rel) => require(path.join(SRC, rel));

/**
 * @param {{stock: Array<object>, names?: Object<string,string>}} a
 *   stock = Inventory rows ({packageNo, design, shade, warehouse, status, yards});
 *   names = Users-sheet names by Telegram id
 */
function setup({ stock, names = {} }) {
  const stockTakesRepository = src('repositories/stockTakesRepository');
  const settingsRepository = src('repositories/settingsRepository');
  const fake = createFakeSheets({
    StockTakes: [[...stockTakesRepository.HEADERS]],
    Settings: [['key', 'value', 'updated_at']],
  });
  installFakeSheets(fake);
  installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
  const controller = loadController();

  const world = { stock: stock.map((r) => ({ ...r })) };
  const inventoryRepository = src('repositories/inventoryRepository');
  inventoryRepository.getAll = async () => world.stock.map((r) => ({ ...r }));
  inventoryRepository.getWarehouses = async () => [...new Set(world.stock.map((r) => r.warehouse))];
  src('repositories/auditLogRepository').append = async () => {};
  const usersRepository = src('repositories/usersRepository');
  usersRepository.findByUserId = async (id) => (names[String(id)] ? { user_id: String(id), name: names[String(id)] } : null);
  usersRepository.getAll = async () => [];
  // The look at the sheet after a Submit whose outcome is not known runs on a
  // timer in production; a test that wants it asks for it.
  src('flows/auditFinalPdfFlow')._internals.setFollowUpMs(0);
  // A Users read that is on its way is waited for; in tests there is nothing to wait for.
  src('services/auditFinalPdf')._internals.setUsersWaitMs(0);

  const { lagosDayPlus } = src('utils/dates');

  /** The instant `days` Lagos days ago at a Lagos hour (Lagos is UTC+1). Never one that has not come yet: "today at 08:00" in a run at 00:20 is a second ago. */
  const ago = (days, hour = 10, min = 0) => new Date(Math.min(Date.now() - 1000, Date.parse(
    `${lagosDayPlus(-days)}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00+01:00`))).toISOString();
  /** The Lagos day `days` days ago, 'YYYY-MM-DD'. */
  const dayAgo = (days) => lagosDayPlus(-days);

  let minted = 0;
  /** Write one StockTakes row straight onto the sheet (a fixture of the past). Returns its id. */
  function seed(o) {
    minted += 1;
    const id = o.id || `ST-seed-${minted}`;
    const note = o.note && typeof o.note === 'object' ? JSON.stringify(o.note) : (o.note || '');
    fake._store.get('StockTakes').push([
      id, o.location || '', o.warehouse, o.design || '',
      o.sheet_bales || 0, o.sheet_bundles || 0, o.sheet_yards || 0,
      o.result || 'reconciled', o.auditor || '', o.at,
      o.counted_bales === undefined ? '' : o.counted_bales,
      o.counted_bundles === undefined ? '' : o.counted_bundles,
      note,
    ]);
    stockTakesRepository.invalidateCache();
    // A PDF seeded as history was sent on to the admins when it was made
    // (the morning check sends on a recent one that never was): `unsent: true` leaves that out.
    if (o.result === 'pdf_submitted' && !o.unsent) src('services/auditFinalPdfReminder').markTold(`sent:${id}`);
    return id;
  }

  /** Set one Settings cell (the row is added or replaced). */
  function setting(key, value) {
    const rows = fake._store.get('Settings');
    const i = rows.findIndex((r) => r[0] === key);
    if (i >= 0) rows[i] = [key, String(value), ''];
    else rows.push([key, String(value), '']);
    settingsRepository.invalidateCache();
  }

  /** Every StockTakes row as the repository reads it now. */
  const rows = () => stockTakesRepository.getAllFresh();
  /** The PDF rows of a store, oldest first. */
  const pdfRows = async (store) => (await rows())
    .filter((r) => stockTakesRepository.isPdfRow(r) && r.warehouse.toLowerCase() === store.toLowerCase());

  /** Message ids are unique across every bot of a test file (each fake bot counts from 1001 on its own). */
  let nextMessageId = 50000;

  /** A bot that records what it is asked to send, with the message each send returned. */
  function makeBot() {
    const bot = strict(createFakeBot());
    for (const m of ['sendMessage', 'sendDocument']) {
      const orig = bot[m].bind(bot);
      bot[m] = async (...a) => {
        const res = await orig(...a);
        nextMessageId += 1;
        res.message_id = nextMessageId;
        bot.calls[bot.calls.length - 1].result = res;
        return res;
      };
    }
    /** Messages and documents sent to one chat. */
    bot.to = (chatId) => bot.calls.filter((c) => (c.method === 'sendMessage' || c.method === 'sendDocument')
      && String(c.args.chatId) === String(chatId));
    /** Every text a chat was shown: sent or edited. */
    bot.shown = (chatId) => bot.calls
      .filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === String(chatId))
        || (c.method === 'editMessageText' && String(c.args.opts && c.args.opts.chat_id) === String(chatId)))
      .map((c) => ({
        text: c.args.text || '',
        kb: ((c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard) || []).flat(),
        id: c.method === 'sendMessage' ? c.result && c.result.message_id : c.args.opts.message_id,
        method: c.method,
      }));
    /** The last thing a chat was shown. */
    bot.last = (chatId) => { const all = bot.shown(chatId); return all[all.length - 1] || { text: '', kb: [], id: null }; };
    /** The texts of the toasts and alerts answered to taps. */
    bot.toasts = () => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '');
    return bot;
  }

  /** A tap. */
  const tap = (bot, data, uid, msgId = 5, chatId = uid) => controller.handleCallbackQuery(bot, {
    id: `cb-${Math.random().toString(36).slice(2)}`, data, from: { id: uid },
    message: { chat: { id: chatId }, message_id: msgId },
  });
  /** Tap the button of the chat's last screen whose label matches. */
  async function tapLabel(bot, uid, re, msgId) {
    const screen = bot.last(uid);
    const b = screen.kb.find((x) => re.test(x.text));
    assert.ok(b, `a button ${re} on: ${screen.kb.map((x) => x.text).join(' | ')}`);
    await tap(bot, b.callback_data, uid, msgId === undefined ? (screen.id || 5) : msgId);
    return b;
  }
  /** A document sent to the bot. */
  const sendDoc = (bot, uid, o = {}, chatId = uid) => controller.handleFileMessage(bot, {
    from: { id: uid }, chat: { id: chatId },
    document: {
      file_id: o.id || 'FILE1', file_unique_id: o.u || `U-${o.id || 'FILE1'}`,
      file_name: o.name === undefined ? 'Kano office.pdf' : o.name,
      mime_type: o.mime === undefined ? 'application/pdf' : o.mime, file_size: o.size || 14 * 1024 * 1024,
    },
  });
  /** A photo sent to the bot. */
  const sendPhoto = (bot, uid, chatId = uid) => controller.handleFileMessage(bot, {
    from: { id: uid }, chat: { id: chatId }, photo: [{ file_id: 'ph-small' }, { file_id: 'ph-large' }],
  });
  /** A typed message. */
  const say = (bot, uid, text, chatId = uid) => controller.handleMessage(bot, { from: { id: uid }, chat: { id: chatId }, text });

  /** Open the audit of a store (tile → location → warehouse) on message 5. */
  async function openStore(bot, uid, store) {
    await tap(bot, 'act:warehouse_audit', uid, 5);
    for (let i = 0; i < 3; i += 1) {
      const screen = bot.last(uid);
      if (screen.text.startsWith(`🔍 ${store} — `) || screen.text.startsWith(`🔍 ${store}\n`)) return screen;
      const loc = await src('flows/warehouseAuditFlow')._internals.locationOf(store);
      const b = screen.kb.find((x) => /^wai:wh:/.test(x.callback_data || '') && x.text === `🏬 ${store}`)
        || screen.kb.find((x) => /^wai:loc:/.test(x.callback_data || '') && x.text.startsWith(`📍 ${loc} `));
      assert.ok(b, `a way to ${store} on: ${screen.kb.map((x) => x.text).join(' | ')}`);
      await tap(bot, b.callback_data, uid, 5);
    }
    const screen = bot.last(uid);
    assert.ok(screen.text.startsWith(`🔍 ${store}`), `the checklist of ${store}: ${screen.text.slice(0, 80)}`);
    return screen;
  }

  /** Count one design on the tap pad: `keys` like ['1'] or ['0','p','1']. */
  async function padCount(bot, uid, design, keys) {
    const chip = bot.last(uid).kb.find((x) => /^wai:ck:/.test(x.callback_data || '') && x.text.endsWith(` ${design}`));
    assert.ok(chip, `an open chip for ${design}`);
    await tap(bot, chip.callback_data, uid, 5);
    for (const k of keys) await tap(bot, `wai:k:${k}`, uid, 5);
    await tap(bot, 'wai:padok', uid, 5);
  }

  /** Empty the StockTakes sheet and every memory of the step (a fresh scenario in the same world). */
  function wipe() {
    fake._store.set('StockTakes', [[...stockTakesRepository.HEADERS]]);
    stockTakesRepository.invalidateCache();
    resetMemory();
  }

  /**
   * A stand-in for Postgres `job_runs` (the tests have no database): what
   * the morning check remembers across a restart. Returns the rows and a
   * function that puts the real repository back.
   */
  function fakeJobRuns() {
    const repo = src('repositories/jobRunsRepository');
    const real = { record: repo.record, hasOk: repo.hasOk, latest: repo.latest };
    const kept = [];
    repo.record = async (job, day, status, detail = {}) => { kept.push({ job: String(job), day: String(day), status, detail }); return kept.length; };
    repo.hasOk = async (job, day) => kept.some((r) => r.job === String(job) && r.day === String(day) && r.status === 'ok');
    repo.latest = async (job, statuses = ['ok', 'manual']) => [...kept].reverse().find((r) => r.job === String(job) && statuses.includes(r.status)) || null;
    return { rows: kept, restore: () => Object.assign(repo, real) };
  }

  function resetMemory() {
    for (const id of ['4242', '4343', '5555', '777', '888']) src('utils/sessionStore').clear(id);
    src('flows/auditFinalPdfFlow')._internals._reset();
    src('services/auditFinalPdfReminder')._reset();
  }

  return {
    src, fake, controller, world, ago, dayAgo, seed, setting, rows, pdfRows, makeBot,
    tap, tapLabel, sendDoc, sendPhoto, say, openStore, padCount, resetMemory, wipe, fakeJobRuns,
    stockTakesRepository, settingsRepository, usersRepository, inventoryRepository,
    sheets: src('repositories/sheetsClient'), auth: src('middlewares/auth'),
    finalPdf: src('services/auditFinalPdf'), cards: src('services/auditFinalPdfCards'),
    flow: src('flows/auditFinalPdfFlow'), reminder: src('services/auditFinalPdfReminder'),
    sessionStore: src('utils/sessionStore'), fmtDate: src('utils/formatDate'),
  };
}

module.exports = { setup };
