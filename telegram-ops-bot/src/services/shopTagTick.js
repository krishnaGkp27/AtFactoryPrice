'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop: the one tick (every five minutes, and shortly after a start).
 *
 *   1. What is OWED is done: a waiting tag whose admins were not told (or one of them), an admin's
 *      own saved tag or a removed place the other admins were not told of, a decided tag whose
 *      tagger was not told,
 *      a decided tag whose cards and maps are still open with an admin, a merge whose tags were
 *      not moved. (The live taps do these at once; this is for a send that failed, or a restart
 *      in between.)
 *   2. Once a day, in the morning window: saved tags that were never sent are deleted after
 *      Settings SHOP_TAG_DRAFT_DAYS and each person is told; a wait for a position that nobody
 *      answered is dropped.
 *   3. Once each working morning: one line to every person whose tags are saved and not sent,
 *      and one line to the admins while any tag waits.
 *   4. The ShopTags tab is rewritten from the database: when a change marked it, once after a
 *      start, and once a day.
 *
 * A card, a decision and a deletion are claimed row by row before they are sent, so a second tick
 * or a second bot process sends none of them twice. The morning lines go by the day's mark, read
 * and then written: two processes in the very same second (a deploy at that minute) would send
 * them twice. Nothing here throws, and nothing waits without a limit on the database.
 */

const logger = require('../utils/logger');
const repo = require('../repositories/shopTagsRepository');
const shopTags = require('./shopTags');
const cards = require('./shopTagCards');

const TICK_MS = 5 * 60 * 1000;
const FIRST_TICK_MS = 45 * 1000;
const GRACE_SEC = 120;
const GIVE_UP_MS = 3 * 24 * 3600 * 1000; // a notice nobody could be sent for this long is not tried for ever
const OPEN_HOURS = 24;
const LAST_HOUR = 18; // no deletion and no morning line from 18:00 Lagos (what is owed goes out at any hour)
let _waitMs = 8000;
const NEVER_DAYS = 100000; // for the store, when a saved tag is never deleted (Settings SHOP_TAG_DRAFT_DAYS = 0)
const JOB_SWEEP = 'shop_tag_sweep';
const JOB_MORNING = 'shop_tag_morning';
const JOB_SNAPSHOT = 'shop_tag_snapshot';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

let _timer = null;
let _first = null;
let _running = false;
let _runningSince = 0;
const STUCK_MS = 15 * 60 * 1000; // a tick that hangs on a call that never answers does not stop the next ones for ever
const _logged = new Map();
const LOG_AGAIN_MS = 60 * 60 * 1000;
let _bootSnapshot = false;
const _doneDay = {};

/** One line an hour for each thing that goes wrong, however many ticks it lasts. */
function logOnce(line) {
  const now = Date.now();
  if (now - (_logged.get(line) || 0) < LOG_AGAIN_MS) return;
  if (_logged.size > 50) _logged.clear();
  _logged.set(line, now);
  logger.warn(`shopTagTick: ${line}`);
}

/**
 * The tables are not there: the database could not be reached in the second the bot started, and the
 * migrations run only then. They are run again (each is applied once, in a transaction), or the tile
 * would say "try again in a few minutes" until the next restart.
 */
async function bringTables() {
  try {
    const res = await answered(require('../db/migrations').migrate(), 60 * 1000, 'the database');
    if (res && res.applied.length) logger.info(`shopTagTick: migrations applied late: ${res.applied.join(', ')}`);
  } catch (e) { logOnce(`the migrations could not be run: ${shopTags.reasonOf(e)}`); }
}

/** Wait for a promise at most `ms`; after that answer `fallback` (the call itself is not cancelled). */
function within(promise, ms, fallback) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); if (timer.unref) timer.unref(); }),
  ]).finally(() => clearTimeout(timer));
}

/** The same where there is nothing to fall back on: no answer is an error, and the caller does nothing. */
function answered(promise, ms, who) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${who} did not answer`)), ms); if (timer.unref) timer.unref(); }),
  ]).finally(() => clearTimeout(timer));
}

let _callMs = 30 * 1000;
/** The bot, each call of it limited: one that never answers must not keep the people behind it from their line. */
function limited(bot) {
  return new Proxy(bot, {
    get(target, name) {
      const f = target[name];
      return typeof f === 'function' ? (...a) => answered(f.apply(target, a), _callMs, 'Telegram') : f;
    },
  });
}

async function doneOn(job, day) {
  if (_doneDay[job] === day) return true;
  const jobRuns = require('../repositories/jobRunsRepository');
  if (await within(jobRuns.hasOk(job, day), _waitMs, false)) { _doneDay[job] = day; return true; }
  return false;
}

async function markDone(job, day, detail) {
  _doneDay[job] = day;
  const jobRuns = require('../repositories/jobRunsRepository');
  await within(jobRuns.record(job, day, 'ok', detail || {}), _waitMs, null);
}

function lagosParts(now) {
  return require('./photoWork').lagosParts(now);
}

async function isWorkingDay(weekday) {
  let days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  try {
    const cfg = await require('./attendanceService').getConfig();
    if (cfg && Array.isArray(cfg.workingDays) && cfg.workingDays.length) days = cfg.workingDays;
  } catch (_) { /* the default */ }
  const today = WEEKDAYS[weekday];
  return days.some((d) => String(d).trim().slice(0, 3).toLowerCase() === today.toLowerCase());
}

/* ─────────────────────────────── 1. what is owed ─────────────────────────────── */

/** Was this decided so long ago that the notice is given up (the person left, or blocked the bot)? */
const tooOld = (at, now) => { const t = new Date(at || 0).getTime(); return Number.isFinite(t) && now - t > GIVE_UP_MS; };

async function sendOwed(bot, out, now) {
  await shopTags.settleClaims();
  await shopTags.settleMerges();
  await shopTags.settleCards(bot);
  await shopTags.retryMissed(bot);
  const owed = await repo.owed({ graceSec: GRACE_SEC });
  // marked as told with nothing on record: the bot stopped in between, the mark is given back first
  const marked = (owed.waiting || []).filter((t) => t.adminsToldAt).map((t) => t.id);
  if (marked.length) await shopTags.settleClaims(marked);
  const byTagger = new Map();
  for (const t of owed.waiting || []) {
    const key = String(t.by);
    if (!byTagger.has(key)) byTagger.set(key, []);
    byTagger.get(key).push(t);
  }
  for (const tags of byTagger.values()) {
    const r = await shopTags.tellAdminsWaiting(bot, tags);
    if (r.reached) out.owed += tags.length;
  }
  // What cannot be delivered for three days is marked as told: a person who blocked the bot would
  // otherwise be tried every five minutes for ever and crowd out the ones behind them. The decision
  // stays on their 📨 My sent tags.
  for (const t of owed.own || []) {
    if (tooOld(t.decidedAt, now)) { await repo.claimAdminsTold([t.id]); logOnce('an own-save notice was given up after three days'); continue; }
    if (await shopTags.tellAdminsOwnSave(bot, t)) out.owed += 1;
  }
  for (const t of owed.removed || []) {
    if (tooOld(t.removedAt, now)) { await repo.claimAdminsTold([t.id]); logOnce('a removal notice was given up after three days'); continue; }
    if (await shopTags.tellAdminsRemoved(bot, t)) out.owed += 1;
  }
  for (const t of owed.decided || []) {
    if (tooOld(t.decidedAt, now)) { await repo.claimTaggerTold(t.id); logOnce('a decision notice was given up after three days'); continue; }
    if (await shopTags.tellTagger(bot, t)) out.owed += 1;
  }
  // A decision whose clean-up was cut off (a restart, Telegram not reached): the cards that still
  // offer a decided tag, and its maps, are closed now.
  for (const t of owed.cardsLeft || []) {
    if (tooOld(t.decidedAt, now)) await repo.forgetAdminCards(t.id, t.adminCards);
    else await shopTags.closeCards(bot, t);
  }
}

/* ─────────────────────────────── 2. the sweep ─────────────────────────────── */

/** Deleted tags whose person was not told yet, [{ tag, days, tries }]: nothing is deleted in silence, so the next ticks try again. */
let _untold = [];
const TELL_TRIES = 12; // an hour of ticks; a person who blocked the bot is then left alone

async function tellDeleted(bot) {
  const again = [];
  const list = _untold;
  _untold = []; // whoever is told is off the list at once: a tick that takes over tells nobody twice
  for (const u of list) {
    const staff = await shopTags.stillStaff(u.tag.by);
    if (staff === false) continue; // the person left
    if (staff === null) { again.push(u); continue; } // cannot be asked just now: no try is used up
    try {
      await bot.sendMessage(u.tag.by, cards.sweptNotice(u.tag, u.days, { isAdmin: shopTags.isRailwayAdmin(u.tag.by) }), { reply_markup: { inline_keyboard: [] } });
    } catch (e) {
      logOnce(`a deleted tag's tagger was not told: ${shopTags.reasonOf(e)}`);
      if (u.tries + 1 < TELL_TRIES) again.push({ ...u, tries: u.tries + 1 });
    }
  }
  _untold.push(...again);
}

/** The saved tags the sweep is about to delete, read before it: its answer can be lost. */
async function expiring(draftDays, now) {
  const before = now - draftDays * 86400000 + 3600000;
  const old = (at) => new Date(at).getTime() <= before;
  const out = [];
  for (const u of (await repo.unsentByPerson()).filter((x) => old(x.oldestAt))) {
    const rows = (await repo.mine(u.by, { statuses: ['saved'], limit: 200 })).rows;
    out.push(...rows.filter((t) => old(t.at)));
  }
  return out;
}

/** What the last sweep was about to delete, and after how many days, kept until it is KNOWN whether it did (its answer can be lost). */
let _maybeGone = [];
let _maybeDays = 0;

/** Which of them are gone? Their people are then told. Throws when the store cannot be read: a later tick settles it. */
async function settleMaybeGone() {
  const gone = [];
  for (const t of _maybeGone) if (!(await repo.get(t.id))) gone.push(t);
  _maybeGone = [];
  _untold.push(...gone.map((tag) => ({ tag, days: _maybeDays, tries: 0 })));
  if (gone.length) shopTags.markSheetDirty();
  return gone.length;
}

/** The day the sweep was held back, because nobody had been warned (see below). */
let _heldDay = '';

/** Whole days a saved tag still has at an instant. */
const daysLeftAt = (taggedAt, when, draftDays) => draftDays - Math.floor((new Date(when).getTime() - new Date(taggedAt).getTime()) / 86400000);

/**
 * Were the people of these tags warned? The last morning line before today must have called each of
 * them deleted "tomorrow", by its number of days and at its hour. Otherwise this morning's line says
 * so and the sweep comes the day after: a tag saved a day after the oldest one is not named on
 * Saturday's line, and no line goes out on Sunday; while the feature is switched off or the bot is
 * down no line goes out at all; and a number made smaller must not delete what was promised ten more
 * days. Throws when it cannot be asked.
 */
async function warned(tags, day, now) {
  const runs = await answered(require('../repositories/jobRunsRepository').since(JOB_MORNING, new Date(now - 5 * 86400000)), _waitMs, 'job_runs');
  if (!runs) return true; // no record of jobs at all (no database): nothing to go by
  // the driver hands a DATE over as that day's midnight on the machine's own clock
  const two = (n) => String(n).padStart(2, '0');
  const dayOf = ({ day: d }) => (d instanceof Date ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` : String(d).slice(0, 10));
  const last = runs.filter((r) => r.status === 'ok' && dayOf(r) < day).sort((a, b) => (dayOf(a) < dayOf(b) ? -1 : 1)).pop();
  const said = (last && last.detail) || {};
  return said.draftDays > 0 && tags.every((t) => daysLeftAt(t.at, said.at, said.draftDays) <= 1);
}

async function sweepOnce(bot, p, s, now, out) {
  if (p.hour < s.reminderHour || p.hour >= LAST_HOUR) return;
  if (_maybeGone.length) out.swept += await settleMaybeGone();
  if (_untold.length) await tellDeleted(bot);
  if (await doneOn(JOB_SWEEP, p.day)) return;
  try { await shopTags.repairMerged(); } catch (e) { logOnce(`merged customers were not looked up: ${shopTags.reasonOf(e)}`); }
  _maybeGone = s.draftDays ? await expiring(s.draftDays, now) : [];
  _maybeDays = s.draftDays;
  if (_maybeGone.length && !(await warned(_maybeGone, p.day, now).catch((e) => { _maybeGone = []; throw e; }))) {
    _maybeGone = [];
    _heldDay = p.day;
    return; // the day is not marked: it is asked again, and answered by tomorrow's record
  }
  let res;
  try {
    res = await repo.sweep({ draftDays: s.draftDays || NEVER_DAYS, openHours: OPEN_HOURS });
  } catch (e) {
    if (!e || e.kind !== 'unknown') { _maybeGone = []; throw e; } // certainly not deleted
    out.swept += await settleMaybeGone();
    await tellDeleted(bot);
    return; // the day is not marked: the next tick sweeps again, and finds nothing more or does it then
  }
  _maybeGone = [];
  const deleted = res.deleted || [];
  await markDone(JOB_SWEEP, p.day, { deleted: deleted.length, opened: res.opened || 0 });
  out.swept += deleted.length;
  _untold.push(...deleted.map((tag) => ({ tag, days: s.draftDays, tries: 0 })));
  await tellDeleted(bot);
  if (deleted.length) shopTags.markSheetDirty();
}

/* ─────────────────────────────── 3. the morning lines ─────────────────────────────── */

async function morningOnce(bot, p, s, now, out) {
  if (p.hour < s.reminderHour || p.hour >= LAST_HOUR) return;
  if (!(await isWorkingDay(p.weekday))) return;
  if (await doneOn(JOB_MORNING, p.day)) return;
  const unsent = await repo.unsentByPerson();
  const waiting = await repo.waitingCount();
  const oldest = waiting ? ((await repo.waiting({ limit: 1, offset: 0 })).rows || [])[0] : null;
  const staff = new Map();
  for (const u of unsent) {
    const ok = await shopTags.stillStaff(u.by);
    if (ok === null) throw new Error('the staff list cannot be read'); // the next tick
    staff.set(String(u.by), ok);
  }
  await markDone(JOB_MORNING, p.day, { people: unsent.length, waiting, draftDays: s.draftDays, at: now.toISOString() });
  const daysLeft = (at) => Math.max(_heldDay === p.day ? 1 : 0, daysLeftAt(at, now, s.draftDays));
  for (const u of unsent) {
    if (!staff.get(String(u.by))) continue; // the person left
    // ✅ Send all is offered only when it can send something
    const can = await repo.counts(u.by).catch(() => ({ sendable: u.n }));
    const left = s.draftDays ? daysLeft(u.oldestAt) : null;
    let due = 1;
    if (left !== null && u.n > 1) {
      const { rows } = await repo.mine(u.by, { statuses: ['saved'], limit: 200 }).catch(() => ({ rows: [] }));
      due = Math.max(1, rows.filter((t) => daysLeft(t.at) <= left).length);
    }
    const card = cards.unsentReminder({ n: u.n, sendable: can.sendable, oldestId: u.oldestId, daysLeft: left, due, isAdmin: shopTags.isRailwayAdmin(u.by) });
    try { await bot.sendMessage(u.by, card.text, { reply_markup: card.keyboard }); out.morning += 1; }
    catch (e) { logOnce(`a morning line was not delivered: ${shopTags.reasonOf(e)}`); }
  }
  if (waiting && oldest) {
    const card = cards.waitingReminder(waiting, oldest.sentAt, now.getTime());
    for (const a of shopTags.adminsExcept([])) {
      try { await bot.sendMessage(a, card.text, { reply_markup: card.keyboard }); out.morning += 1; }
      catch (e) { logOnce(`the admins' morning line was not delivered: ${shopTags.reasonOf(e)}`); }
    }
  }
}

/* ─────────────────────────────── 4. the snapshot tab ─────────────────────────────── */

async function snapshot(p, now, out) {
  const sheet = require('./shopTagSheet');
  const force = !_bootSnapshot || !(await doneOn(JOB_SNAPSHOT, p.day));
  const res = await sheet.flush({ force, now });
  out.snapshot = res;
  if (force && res && res.skipped !== 'failed' && res.skipped !== 'running') {
    _bootSnapshot = true;
    await markDone(JOB_SNAPSHOT, p.day, { rows: res.wrote === undefined ? null : res.wrote, skipped: res.skipped || null });
  }
}

/**
 * One tick. Never throws. `now` can be given by a test.
 * @returns {Promise<{owed:number, swept:number, morning:number, snapshot:object|null, skipped?:string}>}
 */
async function tick(rawBot, { now = new Date() } = {}) {
  const bot = rawBot ? limited(rawBot) : rawBot;
  const out = { owed: 0, swept: 0, morning: 0, snapshot: null };
  const began = Date.now();
  if (_running && began - _runningSince < STUCK_MS) { out.skipped = 'running'; return out; }
  _running = true;
  _runningSince = began;
  try {
    if (!repo.available()) { out.skipped = 'no store'; return out; }
    if (!(await shopTags.enabled())) { out.skipped = 'off'; return out; }
    const at = now instanceof Date ? now : new Date(now);
    const p = lagosParts(at);
    const s = await shopTags.settings();
    const steps = [
      ['owed', () => sendOwed(bot, out, at.getTime())],
      ['sweep', () => sweepOnce(bot, p, s, at.getTime(), out)],
      ['morning', () => morningOnce(bot, p, s, at, out)],
      ['snapshot', () => snapshot(p, at, out)],
    ];
    let noTables = false;
    for (const [name, run] of steps) {
      try { await run(); } catch (e) {
        noTables = noTables || !!(e && e.kind === 'not_ready');
        logOnce(`${name} failed: ${shopTags.reasonOf(e)}`);
      }
    }
    if (noTables) await bringTables();
  } catch (e) {
    logOnce(`tick failed: ${shopTags.reasonOf(e)}`);
  } finally {
    if (_runningSince === began) _running = false; // not when a later tick took over from this one
  }
  return out;
}

/** Start the tick (once). */
function start(bot) {
  if (_timer) return;
  const run = () => tick(bot).catch((e) => logOnce(`tick failed: ${shopTags.reasonOf(e)}`));
  _first = setTimeout(run, FIRST_TICK_MS);
  if (_first.unref) _first.unref();
  _timer = setInterval(run, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function stop() {
  if (_first) clearTimeout(_first);
  if (_timer) clearInterval(_timer);
  _first = null;
  _timer = null;
}

function _reset() {
  stop();
  _running = false;
  _logged.clear();
  _bootSnapshot = false;
  _untold = [];
  _maybeGone = [];
  _maybeDays = 0;
  _heldDay = '';
  _callMs = 30 * 1000;
  _waitMs = 8000;
  for (const k of Object.keys(_doneDay)) delete _doneDay[k];
}

module.exports = { start, stop, tick, _reset, _internals: { within, isWorkingDay, JOB_SWEEP, JOB_MORNING, JOB_SNAPSHOT, GRACE_SEC, setCallMs: (ms) => { _callMs = ms; }, setWaitMs: (ms) => { _waitMs = ms; } } };
