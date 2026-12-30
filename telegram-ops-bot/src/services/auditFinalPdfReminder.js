'use strict';

/**
 * AUD-P1 — the morning check of the audit's final step (BUSINESS_RULES 29).
 *
 * Once a working day (the attendance working days), at the first check at or
 * after AUDIT_PDF_REMINDER_HOUR (9, Lagos; never before 06:00) and before the
 * close of business (18:00): a bot that was down at 09:00 catches up the
 * same day, never at night.
 *
 *   1. A PDF that is owed for a store that was removed, is no longer audited
 *      or has no goods on its list is closed, and every admin is told.
 *   2. A request is opened wherever the rule holds: the weekly request of a
 *      store that is at 100% on its day, and the first request of a store
 *      that was at 100% before the step existed.
 *   3. Each PDF that is still owed is asked again: the request card goes to
 *      the person once more (one live card; not on the day the request
 *      itself went out).
 *   4. The admins are told, once per request, with ✖ Close without a PDF:
 *      at once when nobody can be asked (nobody who counted may use the
 *      bot, or the person asked no longer can), else when the PDF has been
 *      owed for AUDIT_PDF_TELL_ADMINS_DAYS days.
 *
 * NOTHING is decided on a sheet that could not be read. The store list is
 * read strictly: a failed read of Inventory or Settings ends the check with
 * nothing written or sent, the day is not marked done, and the next check
 * (five minutes later) does the work. A store never drops off the list, and
 * its owed PDF is never closed, because a read failed.
 *
 * The day is remembered in Postgres `job_runs` (and in memory), so a
 * redeploy does not repeat it; with no database it can repeat after a
 * restart.
 */

const finalPdf = require('./auditFinalPdf');
const cards = require('./auditFinalPdfCards');
const jobRuns = require('../repositories/jobRunsRepository');
const stockTakesRepository = require('../repositories/stockTakesRepository');
const config = require('../config');
const logger = require('../utils/logger');
const { dayNo } = require('../utils/dateRange');
const { todayInLagos } = require('../utils/dates');

const TICK_MS = 5 * 60 * 1000;
const FIRST_TICK_MS = 3 * 60 * 1000;
/** A check that has not come back after this long is given up on (a read that never answered). */
const STUCK_MS = 15 * 60 * 1000;
const JOB = 'audit_final_pdf';
const TOLD_JOB = 'audit_final_pdf_told:';
/** The check never starts at or after this Lagos hour (the close of business). */
const END_HOUR = 18;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const R = finalPdf.R;

let _timer = null;
let _first = null;
let _running = false;
let _runningSince = 0;
let _doneDay = '';
let _lastError = '';
/** store key → the Lagos day its owed PDF was last asked again (memory). */
const _remindedOn = new Map();
/** ids of the rows whose notice went to the admins (memory, beside job_runs). */
const _told = new Set();
/** store keys whose request may be on the sheet with nobody told (a write whose answer was lost). */
const _unannounced = new Set();
/** request id → what to say once a closing by the bot, whose answer was lost, is found on the sheet. */
const _closeUnclear = new Map();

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

/** Was the admins' notice of this row already given? */
async function wasTold(rowId) {
  if (_told.has(rowId)) return true;
  try {
    if (await jobRuns.latest(`${TOLD_JOB}${rowId}`, ['ok'])) { _told.add(rowId); return true; }
  } catch (_) { /* memory only */ }
  return false;
}

/**
 * The admins' notice of a row was given (it reached at least one admin):
 * remembered in memory and in `job_runs`, so it is given once. Never throws.
 * @param {string} rowId the request row, or the send-back row, that asks
 * @param {{store?: string, today?: string}} [a]
 */
async function markTold(rowId, { store = '', today } = {}) {
  const id = String(rowId || '');
  if (!id) return;
  _told.add(id);
  try { await jobRuns.record(`${TOLD_JOB}${id}`, today || todayInLagos(), 'ok', { store }); } catch (_) { /* memory holds it */ }
}

/** A request of this store may be on the sheet with nobody told: the next check tells. */
function noteUnannounced(store) {
  const k = finalPdf.storeKey(store);
  if (k) _unannounced.add(k);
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

/** Everyone is told that the bot closed a request: the admins, and the person who was asked. Never throws. */
async function tellClosed(bot, { store, why, asked }) {
  try {
    await cards.tellAdmins(bot, { text: `📎 ${store} · final PDF closed by the bot\nThe PDF is no longer asked: ${why}.` });
    if (asked) {
      const text = `📎 ${store} · final step\nThe PDF is no longer asked: ${why}.`;
      const edited = await cards.settleRequestCard(bot, asked, store, text);
      if (!edited) { try { await bot.sendMessage(asked, text); } catch (_) { /* cannot be reached */ } }
    }
  } catch (e) { logOnce(`${store}: the closing could not be told: ${e.message}`); }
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
  // Who may still use the bot comes from the Users sheet: nothing is decided
  // before it was read once in this process (it throws when it cannot be).
  await finalPdf.ensureUsersRead();
  let all = await stockTakesRepository.getAllFresh();
  // Strict: a sheet that cannot be read throws here and ends the check.
  const audited = await finalPdf.auditStores({ strict: true });
  const auditedByKey = new Map(audited.map((w) => [finalPdf.storeKey(w), w]));
  const openedNow = new Set();
  const closedNow = new Set();

  // 0 · a closing by the bot whose answer was lost: when it is on the sheet, it is told now
  for (const [requestId, item] of [..._closeUnclear]) {
    _closeUnclear.delete(requestId);
    const landed = all.some((r) => r.result === R.CLOSED && String(r.auditor) === 'auto'
      && String(finalPdf.noteOf(r).req) === String(requestId));
    if (!landed) continue;
    closedNow.add(item.key);
    out.closed += 1;
    await tellClosed(bot, item);
  }

  // 1 · a PDF owed where none can be made any more
  for (const [key, written] of storesWithPdfRows(all)) {
    if (closedNow.has(key)) continue;
    let pending = null;
    try {
      const state = finalPdf.pdfState(finalPdf.splitStore(all, written).pdf);
      if (!state.owed) continue;
      const name = auditedByKey.get(key);
      let why = '';
      if (!name) why = 'the store is not audited any more';
      else if (!(await audit()._internals.loadChecklist({ warehouse: name })).length) why = 'the store has no goods on its list';
      if (!why) continue;
      const store = name || written;
      pending = { requestId: String(state.request.stocktake_id), item: { key, store, why, asked: state.asked } };
      const res = await finalPdf.close({ requestId: pending.requestId, by: 'auto', why: name ? 'no_goods' : 'removed', auto: true });
      if (!res.ok) continue;
      closedNow.add(key);
      out.closed += 1;
      await tellClosed(bot, pending.item);
    } catch (e) {
      out.clean = false;
      if (e && e.unclear && pending) _closeUnclear.set(pending.requestId, pending.item);
      logOnce(`${written}: an owed PDF could not be closed: ${e.message}`);
    }
  }

  // 2 · a request wherever the rule holds
  for (const name of audited) {
    const key = finalPdf.storeKey(name);
    try {
      const ctx = await finalPdf.readStore(name);
      if (!finalPdf.decide({ settings, state: ctx.state, snap: ctx.snap, today }).open) continue;
      const res = await finalPdf.ensureRequest(name, { by: 'auto', today });
      if (!res.opened) continue;
      openedNow.add(key);
      out.opened += 1;
      const told = await flow().announce(bot, res);
      // The card did not reach the person: the next check (five minutes on)
      // tries once more, and tells the admins when that fails too.
      if (res.ask && !(told && told.sent)) { _unannounced.add(key); out.clean = false; }
      // Nobody to ask, and the notice reached no admin: the next check gives it.
      if (!res.ask && !(told && told.told)) out.clean = false;
    } catch (e) {
      out.clean = false;
      // The request may be on the sheet with nobody told: step 3 of the next check tells.
      if (e && e.unclear) _unannounced.add(key);
      logOnce(`${name}: the request could not be opened: ${e.message}`);
    }
  }

  // 3 and 4 · what is still owed, read again: a PDF may have arrived while this check worked
  all = await stockTakesRepository.getAllFresh();
  for (const name of audited) {
    const key = finalPdf.storeKey(name);
    if (openedNow.has(key) || closedNow.has(key)) continue;
    try {
      const state = finalPdf.pdfState(finalPdf.splitStore(all, name).pdf);
      if (!state.owed) { _unannounced.delete(key); continue; }
      const rowId = String(state.owedBy.stocktake_id);
      const askedDay = finalPdf.rowDay(state.owedBy);
      // The person asked; when the request names nobody who can be asked
      // any more, somebody who counted since and may send the PDF.
      let person = state.asked && finalPdf.usable(state.asked) ? state.asked : '';
      if (!person) {
        const ctx = await finalPdf.readStore(name);
        const alt = finalPdf.personToAsk(ctx.snap, ctx.state);
        if (alt && finalPdf.mayAttach(alt, ctx.state, ctx.snap)) person = alt;
      }
      const canAsk = !!person;

      // 3 · the person is asked again: one try a day, and not on the day the
      // card first went out (unless that card is not known to have gone out)
      let unreached = false;
      if (canAsk && _remindedOn.get(key) !== today && (askedDay !== today || _unannounced.has(key))) {
        const sent = await cards.sendRequestCard(bot, person, await flow().requestCardFor(bot, name, state), { store: name });
        _remindedOn.set(key, today);
        _unannounced.delete(key);
        if (sent.sent) out.reminded += 1;
        else unreached = true;
      }

      // 4 · the admins: at once when nobody can be asked or the card could
      // not be delivered, else after tellDays
      const days = askedDay ? todayNo - dayNo(askedDay) : Infinity; // a day that cannot be read is old enough
      const due = !canAsk || unreached || (settings.tellDays > 0 && days >= settings.tellDays);
      if (due && !(await wasTold(rowId))) {
        const card = cards.notSentCard({
          store: name,
          askedName: (person || state.asked) ? await flow().nameOf(person || state.asked, bot) : '',
          gone: !person && !!state.asked,
          unreached,
          sinceDay: askedDay,
          days,
          requestId: String(state.request.stocktake_id),
          n: finalPdf.noteOf(state.request).n,
        });
        const res = await cards.tellAdmins(bot, card);
        if (res.sent) {
          await markTold(rowId, { store: name, today });
          out.told += 1;
        } else {
          out.clean = false;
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
  if (_running) {
    if (Date.now() - _runningSince < STUCK_MS) { out.skipped = 'running'; return out; }
    logOnce('a check did not come back within 15 minutes; a new one starts');
  }
  _running = true;
  _runningSince = Date.now();
  const mine = _runningSince;
  try {
    if (!config.warehouseAudit || !config.warehouseAudit.enabled) { out.skipped = 'off'; return out; }
    const p = lagosParts(at);
    // Done for this Lagos day (memory), or outside the hours a check can run in: nothing is read at all.
    if (_doneDay === p.day) { out.skipped = 'done'; return out; }
    if (p.hour < finalPdf.FIRST_HOUR || p.hour >= END_HOUR) { out.skipped = 'hour'; return out; }
    let settings;
    try { settings = await finalPdf.readSettings({ strict: true }); } catch (e) {
      logOnce(`Settings could not be read, nothing was sent: ${e.message}`);
      out.skipped = 'settings';
      return out;
    }
    if (!settings.on) { out.skipped = 'off'; return out; }
    if (p.hour < settings.hour) { out.skipped = 'hour'; return out; }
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
    logOnce(`the check failed, nothing more was sent: ${e.message}`);
    out.skipped = 'error';
    return out;
  } finally {
    if (_runningSince === mine) _running = false;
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
  _running = false; _runningSince = 0; _doneDay = ''; _lastError = '';
  _remindedOn.clear(); _told.clear(); _unannounced.clear(); _closeUnclear.clear();
  stop();
}

module.exports = {
  tick, run, start, stop, markTold, noteUnannounced, JOB, END_HOUR, STUCK_MS, _reset,
  _internals: { isWorkingDay, storesWithPdfRows, pending: () => ({ unannounced: [..._unannounced], closeUnclear: [..._closeUnclear.keys()] }) },
};
