'use strict';

/**
 * AUD-P1 — the morning check of the audit's final step (BUSINESS_RULES 29).
 *
 * Once a working day (the attendance working days), at the first check at or
 * after AUDIT_PDF_REMINDER_HOUR (9, Lagos) and before the close of business:
 * a bot that was down at 09:00 catches up the same day, never at night.
 *
 *   1. A PDF that is owed for a store that was removed, is no longer audited
 *      or has no goods on its list is closed, and every admin is told.
 *   2. A request is opened wherever the rule holds: the weekly request of a
 *      store that is at 100% on its day, and the first request of a store
 *      that was at 100% before the step existed.
 *   3. Each PDF that is still owed is asked again: the request card goes to
 *      the person once more (one live card; not for a request opened in
 *      this run).
 *   4. A PDF owed for AUDIT_PDF_TELL_ADMINS_DAYS days or more is told to
 *      every admin, once, with ✖ Close without a PDF.
 *
 * The day is remembered in Postgres `job_runs` (and in memory), so a
 * redeploy does not repeat it; with no database it can repeat after a
 * restart. A sheet that cannot be read: nothing is sent for that store, the
 * day is not marked done, and the next check tries again.
 */

const finalPdf = require('./auditFinalPdf');
const cards = require('./auditFinalPdfCards');
const jobRuns = require('../repositories/jobRunsRepository');
const stockTakesRepository = require('../repositories/stockTakesRepository');
const config = require('../config');
const logger = require('../utils/logger');
const { dayNo } = require('../utils/dateRange');

const TICK_MS = 5 * 60 * 1000;
const FIRST_TICK_MS = 3 * 60 * 1000;
const JOB = 'audit_final_pdf';
const TOLD_JOB = 'audit_final_pdf_told:';
/** The check never starts at or after this Lagos hour (the close of business). */
const END_HOUR = 18;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const R = finalPdf.R;

let _timer = null;
let _first = null;
let _running = false;
let _doneDay = '';
let _lastError = '';
/** store key → the Lagos day its owed PDF was last asked again (memory). */
const _remindedOn = new Map();
/** ids of the rows whose "not sent" notice went to the admins (memory, beside job_runs). */
const _told = new Set();

/** Log a failure once until a different one (or a clean run) comes. */
function logOnce(msg) {
  if (msg === _lastError) return;
  _lastError = msg;
  logger.warn(`auditFinalPdfReminder: ${msg}`);
}

const flow = () => require('../flows/auditFinalPdfFlow');
const audit = () => require('../flows/warehouseAuditFlow');
const lagosParts = (at) => require('./photoWork').lagosParts(at);

/** Is this Lagos weekday a working day (the attendance working days)? A failed read = the default Monday to Saturday. */
async function isWorkingDay(weekday) {
  let days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  try {
    const cfg = await require('./attendanceService').getConfig();
    if (cfg && Array.isArray(cfg.workingDays) && cfg.workingDays.length) days = cfg.workingDays;
  } catch (_) { /* the default */ }
  const today = WEEKDAYS[weekday];
  return days.some((d) => String(d).trim().slice(0, 3).toLowerCase() === today.toLowerCase());
}

/** Has the check run on this Lagos day? (memory, then Postgres) */
async function doneOn(day) {
  if (_doneDay === day) return true;
  try {
    if (await jobRuns.hasOk(JOB, day)) { _doneDay = day; return true; }
  } catch (e) { logOnce(`job_runs could not be read: ${e.message}`); }
  return false;
}

/** Was the "not sent" notice of this row already sent to the admins? */
async function wasTold(rowId) {
  if (_told.has(rowId)) return true;
  try {
    if (await jobRuns.latest(`${TOLD_JOB}${rowId}`, ['ok'])) { _told.add(rowId); return true; }
  } catch (_) { /* memory only */ }
  return false;
}

/** The stores that have PDF rows, by key → the name as the record spells it. */
function storesWithPdfRows(all) {
  const map = new Map();
  for (const r of all || []) {
    if (!stockTakesRepository.isPdfRow(r)) continue;
    const k = finalPdf.storeKey(r.warehouse);
    if (k && !map.has(k)) map.set(k, r.warehouse);
  }
  return map;
}

/**
 * The check itself.
 * @param {object} bot
 * @param {{settings: object, today: string}} a  today = the Lagos day
 * @returns {Promise<{closed: number, opened: number, reminded: number, told: number, clean: boolean}>}
 */
async function run(bot, { settings, today }) {
  const out = { closed: 0, opened: 0, reminded: 0, told: 0, clean: true };
  const todayNo = dayNo(today);
  let all = await stockTakesRepository.getAllFresh();
  const audited = await finalPdf.auditStores();
  const auditedByKey = new Map(audited.map((w) => [finalPdf.storeKey(w), w]));
  const openedNow = new Set();
  const closedNow = new Set();

  // 1 · a PDF owed where none can be made any more
  for (const [key, written] of storesWithPdfRows(all)) {
    try {
      const state = finalPdf.pdfState(finalPdf.splitStore(all, written).pdf);
      if (!state.owed) continue;
      const name = auditedByKey.get(key);
      let why = '';
      if (!name) why = 'the store is not audited any more';
      else if (!(await audit()._internals.loadChecklist({ warehouse: name })).length) why = 'the store has no goods on its list';
      if (!why) continue;
      const res = await finalPdf.close({ requestId: state.request.stocktake_id, by: 'auto', why: name ? 'no_goods' : 'removed', auto: true });
      if (!res.ok) continue;
      closedNow.add(key);
      out.closed += 1;
      const store = name || written;
      await cards.tellAdmins(bot, { text: `📎 ${store} · final PDF closed by the bot\nThe PDF is no longer asked: ${why}.` });
      if (state.asked) {
        const text = `📎 ${store} · final step\nThe PDF is no longer asked: ${why}.`;
        const edited = await cards.settleRequestCard(bot, state.asked, store, text);
        if (!edited) { try { await bot.sendMessage(state.asked, text); } catch (_) { /* cannot be reached */ } }
      }
    } catch (e) {
      out.clean = false;
      logOnce(`${written}: an owed PDF could not be closed: ${e.message}`);
    }
  }

  // 2 · a request wherever the rule holds
  for (const name of audited) {
    try {
      const ctx = await finalPdf.readStore(name);
      if (!finalPdf.decide({ settings, state: ctx.state, snap: ctx.snap, today }).open) continue;
      const res = await finalPdf.ensureRequest(name, { by: 'auto', today });
      if (!res.opened) continue;
      openedNow.add(finalPdf.storeKey(name));
      out.opened += 1;
      await flow().announce(bot, res);
      if (!res.ask) { _told.add(String(res.row.stocktake_id)); }
    } catch (e) {
      out.clean = false;
      logOnce(`${name}: the request could not be opened: ${e.message}`);
    }
  }

  // 3 and 4 · what is still owed
  if (out.opened || out.closed) all = await stockTakesRepository.getAll();
  for (const name of audited) {
    const key = finalPdf.storeKey(name);
    if (openedNow.has(key) || closedNow.has(key)) continue;
    try {
      const state = finalPdf.pdfState(finalPdf.splitStore(all, name).pdf);
      if (!state.owed) continue;
      if (state.asked && _remindedOn.get(key) !== today) {
        const sent = await cards.sendRequestCard(bot, state.asked, await flow().requestCardFor(bot, name, state), { store: name });
        _remindedOn.set(key, today);
        if (sent.sent) out.reminded += 1;
      }
      const rowId = String(state.owedBy.stocktake_id);
      const days = todayNo - finalPdf.rowDayNo(state.owedBy, todayNo);
      if (settings.tellDays > 0 && days >= settings.tellDays && !(await wasTold(rowId))) {
        const card = cards.notSentCard({
          store: name,
          askedName: state.asked ? await flow().nameOf(state.asked, bot) : '',
          sinceDay: finalPdf.rowDay(state.owedBy) || today,
          days,
          requestId: String(state.request.stocktake_id),
          n: finalPdf.noteOf(state.request).n,
        });
        const res = await cards.tellAdmins(bot, card);
        if (res.sent) {
          _told.add(rowId);
          out.told += 1;
          try { await jobRuns.record(`${TOLD_JOB}${rowId}`, today, 'ok', { store: name }); } catch (_) { /* memory holds it */ }
        }
      }
    } catch (e) {
      out.clean = false;
      logOnce(`${name}: the reminder could not be sent: ${e.message}`);
    }
  }
  return out;
}

/**
 * One pass of the scheduler. Returns what it did, for tests and logs.
 * @param {object} bot
 * @param {{now?: Date}} [opts]
 */
async function tick(bot, { now } = {}) {
  const at = now || new Date();
  const out = { ran: false, skipped: null, closed: 0, opened: 0, reminded: 0, told: 0 };
  if (_running) { out.skipped = 'running'; return out; }
  _running = true;
  try {
    if (!config.warehouseAudit || !config.warehouseAudit.enabled) { out.skipped = 'off'; return out; }
    const p = lagosParts(at);
    // Done for this Lagos day (memory): nothing is read at all.
    if (_doneDay === p.day) { out.skipped = 'done'; return out; }
    let settings;
    try { settings = await finalPdf.readSettings({ strict: true }); } catch (e) {
      logOnce(`Settings could not be read, nothing was sent: ${e.message}`);
      out.skipped = 'settings';
      return out;
    }
    if (!settings.on) { out.skipped = 'off'; return out; }
    if (p.hour < settings.hour || p.hour >= Math.max(END_HOUR, settings.hour + 1)) { out.skipped = 'hour'; return out; }
    if (!(await isWorkingDay(p.weekday))) { out.skipped = 'day_off'; return out; }
    if (await doneOn(p.day)) { out.skipped = 'done'; return out; }
    const res = await run(bot, { settings, today: p.day });
    Object.assign(out, res, { ran: true });
    if (res.clean) {
      _doneDay = p.day;
      _lastError = '';
      try { await jobRuns.record(JOB, p.day, 'ok', { closed: res.closed, opened: res.opened, reminded: res.reminded, told: res.told }); } catch (e) {
        logOnce(`the day could not be recorded: ${e.message}`);
      }
    }
    return out;
  } catch (e) {
    logOnce(`the check failed: ${e.message}`);
    out.skipped = 'error';
    return out;
  } finally {
    _running = false;
  }
}

/** Arm the scheduler: one check about three minutes after boot, then every five minutes. */
function start(bot) {
  if (_timer) return;
  const go = () => tick(bot).catch((e) => logOnce(`the check failed: ${e.message}`));
  _first = setTimeout(go, FIRST_TICK_MS);
  if (_first.unref) _first.unref();
  _timer = setInterval(go, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function stop() {
  if (_first) clearTimeout(_first);
  if (_timer) clearInterval(_timer);
  _first = null;
  _timer = null;
}

function _reset() {
  _running = false; _doneDay = ''; _lastError = '';
  _remindedOn.clear(); _told.clear();
  stop();
}

module.exports = { tick, run, start, stop, JOB, END_HOUR, _reset, _internals: { isWorkingDay, storesWithPdfRows } };
