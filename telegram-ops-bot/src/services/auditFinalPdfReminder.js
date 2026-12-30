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
const inventoryRepository = require('../repositories/inventoryRepository');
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
const REMINDED_JOB = 'audit_final_pdf_reminded:';
/** A question to the database is given up on after this long (memory then decides). */
const DB_WAIT_MS = 8000;
/** A PDF on record that no admin was sent is sent on by the check for this many days. */
const SENT_ON_DAYS = 3;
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
/** store key → the Lagos day its card could not be delivered (the admins' notice stays due that day). */
const _unreachedOn = new Map();
/** submission id → the Lagos day the check last tried to send it on (one try a day). */
const _sentTryOn = new Map();

/** Log a failure once until a different one (or a clean run) comes. */
function logOnce(msg) {
  if (msg === _lastError) return;
  _lastError = msg;
  logger.warn(`auditFinalPdfReminder: ${msg}`);
}

/** A promise, or a rejection when it has not settled in time (a database that accepts and never answers). */
function bounded(promise) {
  let t;
  const slow = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error('the database answered too slowly')), DB_WAIT_MS);
    if (t.unref) t.unref();
  });
  return Promise.race([promise, slow]).finally(() => clearTimeout(t));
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
    if (await bounded(jobRuns.hasOk(JOB, day))) { _doneDay = day; return true; }
  } catch (e) { logOnce(`job_runs could not be read: ${e.message}`); }
  return false;
}

/**
 * Was this notice already given? The key names the row and the kind of
 * notice: `<row>` the notice after AUDIT_PDF_TELL_ADMINS_DAYS, `<row>:now`
 * the notice given at once (nobody to ask, the card could not be
 * delivered), `closed:<row>` / `closedp:<row>` a closing by the bot told to
 * the admins / to the person, `sent:<row>` a submission sent on to the admins.
 */
async function wasTold(key, { strict = false } = {}) {
  if (_told.has(key)) return true;
  try {
    if (await bounded(jobRuns.latest(`${TOLD_JOB}${key}`, ['ok']))) { _told.add(key); return true; }
  } catch (_) {
    // The database could not be asked. A step that would send something
    // AGAIN on "no mark" (a closing told, a PDF sent on) asks strictly and
    // waits for an answer (null); a first notice goes by memory.
    return strict ? null : false;
  }
  return false;
}

/** Claim a notice in memory before it is sent. false = it is claimed or given already. */
function claim(key) {
  const id = String(key || '');
  if (!id || _told.has(id)) return false;
  _told.add(id);
  return true;
}

/** Take a claim back: the notice reached nobody. */
function unclaim(key) {
  _told.delete(String(key || ''));
}

/**
 * A notice was given (it reached somebody): remembered in memory and in
 * `job_runs`, so it is given once. Never throws.
 * @param {string} key see `wasTold`
 * @param {{store?: string, today?: string}} [a]
 */
async function markTold(key, { store = '', today } = {}) {
  const id = String(key || '');
  if (!id) return;
  _told.add(id);
  try { await bounded(jobRuns.record(`${TOLD_JOB}${id}`, today || todayInLagos(), 'ok', { store })); } catch (_) { /* memory holds it */ }
}

/** Was the person of this store asked again on this Lagos day? (memory, then Postgres: a restart must not ask twice) */
async function wasReminded(key, today) {
  if (_remindedOn.get(key) === today) return true;
  try {
    if (await bounded(jobRuns.hasOk(`${REMINDED_JOB}${key}`, today))) { _remindedOn.set(key, today); return true; }
  } catch (_) { /* memory only */ }
  return false;
}

/** The person of this store was asked today (by the check, or by a count that gave them the card). Never throws. */
async function noteReminded(store, today) {
  const key = finalPdf.storeKey(store);
  const day = today || todayInLagos();
  if (!key) return;
  _remindedOn.set(key, day);
  try { await bounded(jobRuns.record(`${REMINDED_JOB}${key}`, day, 'ok', { store })); } catch (_) { /* memory holds it */ }
}

/** A request of this store may be on the sheet with nobody told: the next check tells. */
function noteUnannounced(store) {
  const k = finalPdf.storeKey(store);
  if (k) _unannounced.add(k);
}

/** The request of this store was told after all. */
function forgetUnannounced(store) {
  _unannounced.delete(finalPdf.storeKey(store));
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

const CLOSE_WHY = {
  removed: 'the store is not audited any more',
  no_goods: 'the store has no goods on its list',
};

/**
 * A closing by the bot is told: the person who was asked (once), and every
 * admin (until one was reached). What is said comes from the closing row
 * itself, so a closing whose answer was lost, or one made before a
 * restart, is told just the same. Never throws.
 * @param {object} row the pdf_closed row
 * @param {Array} all every StockTakes row
 * @param {string} today the Lagos day
 * @param {{fresh?: boolean}} [opts] fresh = this very run has just written the row: nobody can have
 *   been told, so memory decides and the database is not asked (it may be down)
 * @returns {Promise<boolean>} true = the admins have been told
 */
async function tellClosing(bot, row, all, today, { fresh = false } = {}) {
  const id = String(row.stocktake_id);
  const store = row.warehouse;
  const why = CLOSE_WHY[String(finalPdf.noteOf(row).why || '')] || 'no PDF can be made for it';
  try {
    const person = fresh ? _told.has(`closedp:${id}`) : await wasTold(`closedp:${id}`, { strict: true });
    const admins = fresh ? _told.has(`closed:${id}`) : await wasTold(`closed:${id}`, { strict: true });
    // The database cannot say whether this was told: nothing is told twice on a guess.
    if (person === null || admins === null) return false;
    if (!person) {
      // The person asked when it was closed (an admin's send-back may have named another).
      const rows = finalPdf.pdfState(finalPdf.splitStore(all, store).pdf).rows;
      const at = rows.findIndex((r) => String(r.stocktake_id) === id);
      const asked = at > 0 ? finalPdf.pdfState(rows.slice(0, at)).asked : '';
      _told.add(`closedp:${id}`);
      if (asked) {
        const text = `📎 ${store} · final step\nThe PDF is no longer asked: ${why}.`;
        const edited = await cards.settleRequestCard(bot, asked, store, text);
        if (!edited) { try { await bot.sendMessage(asked, text); } catch (_) { /* cannot be reached */ } }
      }
      await markTold(`closedp:${id}`, { store, today });
    }
    if (admins || !claim(`closed:${id}`)) return true;
    const res = await cards.tellAdmins(bot, { text: `📎 ${store} · final PDF closed by the bot\nThe PDF is no longer asked: ${why}.` });
    if (!res.sent) { unclaim(`closed:${id}`); return false; }
    await markTold(`closed:${id}`, { store, today });
    return true;
  } catch (e) {
    logOnce(`${store}: the closing could not be told: ${e.message}`);
    return false;
  }
}

/**
 * The check itself.
 * @param {object} bot
 * @param {{settings: object, today: string}} a  today = the Lagos day
 * @returns {Promise<{closed: number, opened: number, reminded: number, told: number, clean: boolean}>}
 */
async function run(bot, { settings, today, alive = () => true }) {
  const out = { closed: 0, opened: 0, reminded: 0, told: 0, sentOn: 0, clean: true };
  // A check that was given up on (it did not come back in time) and then
  // does come back stops at its next step: a newer check has the day.
  const superseded = () => {
    if (alive()) return false;
    out.clean = false;
    out.superseded = true;
    return true;
  };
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
  const closeFailed = new Set();
  if (superseded()) return out;

  // 0 · a closing by the bot of the last days that was not told yet (its
  // answer was lost, a restart came between, or no admin could be reached):
  // read off the sheet
  for (const r of all) {
    if (r.result !== R.CLOSED || String(r.auditor) !== 'auto') continue;
    const day = finalPdf.rowDay(r);
    if (!day || todayNo - dayNo(day) > SENT_ON_DAYS || todayNo < dayNo(day)) continue;
    if (superseded()) return out;
    if (!(await tellClosing(bot, r, all, today))) out.clean = false;
  }

  // 1 · a PDF owed where none can be made any more
  const toClose = [];
  for (const [key, written] of storesWithPdfRows(all)) {
    if (superseded()) return out;
    try {
      const state = finalPdf.pdfState(finalPdf.splitStore(all, written).pdf);
      if (!state.owed) continue;
      const name = auditedByKey.get(key);
      let why = '';
      if (!name) why = 'removed';
      else if (!(await audit()._internals.loadChecklist({ warehouse: name })).length) why = 'no_goods';
      if (why) toClose.push({ key, written, state, why });
    } catch (e) {
      out.clean = false;
      closeFailed.add(key);
      logOnce(`${written}: an owed PDF could not be looked at: ${e.message}`);
    }
  }
  if (toClose.length) {
    // A stock sheet that names no store with goods at all (it answered
    // empty, or its warehouse cells are gone) is no ground for a closing:
    // every store would read "without goods", or drop off the list, at once.
    let goods = false;
    try {
      goods = (await inventoryRepository.getAll()).some((r) => String(r.warehouse || '').trim() && r.status === 'available');
    } catch (e) { logOnce(`the stock sheet could not be read: ${e.message}`); }
    if (!goods) {
      out.clean = false;
      toClose.forEach((c) => closeFailed.add(c.key));
      logOnce('the stock sheet names no store with goods, nothing is closed on that');
      toClose.length = 0;
    }
  }
  for (const c of toClose) {
    if (superseded()) return out;
    try {
      const res = await finalPdf.close({ requestId: String(c.state.request.stocktake_id), by: 'auto', why: c.why, auto: true });
      if (!res.ok) continue;
      closedNow.add(c.key);
      out.closed += 1;
      if (!(await tellClosing(bot, res.row, [...all, res.row], today, { fresh: true }))) out.clean = false;
    } catch (e) {
      out.clean = false;
      // The store is left alone for the rest of this check: it is not asked
      // for a PDF five minutes before the bot closes the request.
      closeFailed.add(c.key);
      logOnce(`${c.written}: an owed PDF could not be closed: ${e.message}`);
    }
  }

  // 2 · a request wherever the rule holds
  for (const name of audited) {
    if (superseded()) return out;
    const key = finalPdf.storeKey(name);
    try {
      const ctx = await finalPdf.readStore(name);
      if (!finalPdf.decide({ settings, state: ctx.state, snap: ctx.snap, today }).open) continue;
      const res = await finalPdf.ensureRequest(name, { by: 'auto', today });
      if (!res.opened) {
        // The strict list has just named this store: "not audited" here is a
        // read that failed inside, and the request is tried again.
        if (res.why === 'not_audited') out.clean = false;
        continue;
      }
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
  if (superseded()) return out;
  all = await stockTakesRepository.getAllFresh();
  for (const name of audited) {
    if (superseded()) return out;
    const key = finalPdf.storeKey(name);
    if (openedNow.has(key) || closedNow.has(key) || closeFailed.has(key)) continue;
    try {
      const state = finalPdf.pdfState(finalPdf.splitStore(all, name).pdf);
      if (!state.owed) { _unannounced.delete(key); _unreachedOn.delete(key); continue; }
      const rowId = String(state.owedBy.stocktake_id);
      const askedDay = finalPdf.rowDay(state.owedBy);
      // The person asked; when the request names nobody who can be asked
      // any more, somebody whose count the store stands on and who may send the PDF.
      let person = state.asked && finalPdf.usable(state.asked) ? state.asked : '';
      if (!person) {
        const ctx = await finalPdf.readStore(name);
        const alt = finalPdf.personToAsk(ctx.snap, ctx.state);
        if (alt && finalPdf.mayAttach(alt, ctx.state, ctx.snap)) person = alt;
      }
      const canAsk = !!person;

      // 3 · the person is asked again: one try a day, and not on the day the
      // card first went out (unless that card is not known to have gone out)
      let unreached = _unreachedOn.get(key) === today;
      if (canAsk && !unreached && (askedDay !== today || _unannounced.has(key)) && !(await wasReminded(key, today))) {
        // Claimed before the send: a check that was given up on may still be at this very step.
        _remindedOn.set(key, today);
        const sent = await cards.sendRequestCard(bot, person, await flow().requestCardFor(bot, name, state), { store: name });
        _unannounced.delete(key);
        await noteReminded(name, today);
        if (sent.sent) out.reminded += 1;
        else { unreached = true; _unreachedOn.set(key, today); }
      }

      // 4 · the admins: two notices, each with a mark of its own and each
      // decided for itself. At once, when nobody can be asked or the card
      // could not be delivered (also when that happens AFTER the days notice
      // was given); and once when the PDF has been owed for tellDays. One
      // card serves both when both are due.
      const days = askedDay ? todayNo - dayNo(askedDay) : Infinity; // a day that cannot be read is old enough
      const overdue = settings.tellDays > 0 && days >= settings.tellDays;
      const atOnce = !canAsk || unreached;
      const dueNow = atOnce && !(await wasTold(`${rowId}:now`));
      const dueDays = overdue && !(await wasTold(rowId));
      if (dueNow || dueDays) {
        // Every mark whose condition holds is claimed before the send (a
        // check that was given up on may be at this very step) and kept when
        // the card reached somebody.
        const marks = [atOnce ? `${rowId}:now` : '', overdue ? rowId : ''].filter(Boolean).filter(claim);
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
        const res = marks.length ? await cards.tellAdmins(bot, card) : { sent: 0 };
        if (res.sent) {
          for (const m of marks) await markTold(m, { store: name, today });
          out.told += 1;
        } else if (marks.length) {
          marks.forEach(unclaim);
          out.clean = false;
        }
      }
    } catch (e) {
      out.clean = false;
      logOnce(`${name}: the reminder could not be sent: ${e.message}`);
    }
  }

  // 5 · a PDF on record that NO admin has (a restart after a Submit whose
  // answer was lost, or no admin could be reached): sent on, one try a day
  for (const name of audited) {
    if (superseded()) return out;
    let tried = '';
    try {
      const state = finalPdf.pdfState(finalPdf.splitStore(all, name).pdf);
      const sub = state.last && state.last.result === R.SUBMITTED ? state.last : null;
      if (!sub) continue;
      const id = String(sub.stocktake_id);
      const day = finalPdf.rowDay(sub);
      if (!day || todayNo - dayNo(day) > SENT_ON_DAYS || todayNo < dayNo(day)) continue;
      const told = await wasTold(`sent:${id}`, { strict: true });
      // The database cannot say whether it was sent on: nothing is sent twice on a guess.
      if (told === null) { out.clean = false; continue; }
      if (told || _sentTryOn.get(id) === today) continue;
      tried = id;
      _sentTryOn.set(id, today);
      // The sender has a receipt from the day of the Submit: from here they
      // get another only when the PDF reached an admin at last.
      if (await flow().completeSubmission(bot, sub, null, { fromCheck: true })) out.sentOn += 1;
    } catch (e) {
      out.clean = false;
      // Nothing was sent when it threw: the day's one try is not spent.
      if (tried) _sentTryOn.delete(tried);
      logOnce(`${name}: a PDF on record could not be sent on: ${e.message}`);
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
    const res = await run(bot, { settings, today: p.day, alive: () => _runningSince === mine });
    Object.assign(out, res, { ran: true });
    if (res.clean && _runningSince === mine) {
      _doneDay = p.day;
      _lastError = '';
      try { await bounded(jobRuns.record(JOB, p.day, 'ok', { closed: res.closed, opened: res.opened, reminded: res.reminded, told: res.told })); } catch (e) {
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
  _remindedOn.clear(); _told.clear(); _unannounced.clear(); _unreachedOn.clear(); _sentTryOn.clear();
  stop();
}

module.exports = {
  tick, run, start, stop, markTold, wasTold, claim, unclaim, noteUnannounced, forgetUnannounced, noteReminded,
  JOB, TOLD_JOB, REMINDED_JOB, END_HOUR, STUCK_MS, SENT_ON_DAYS, _reset,
  _internals: { isWorkingDay, storesWithPdfRows, tellClosing, pending: () => ({ unannounced: [..._unannounced], unreached: [..._unreachedOn.keys()] }) },
};
