'use strict';

/**
 * AUD-P1 — the audit's final step: a PDF of the store's pictures, asked from
 * the person who counted, once a week (owner, 28 / 29 / 30-Dec-2026;
 * BUSINESS_RULES 29; spec `specs/AUD-P1_AUDIT_FINAL_PDF.md`).
 *
 * This file is the RULES and the RECORD. The screens are in
 * `flows/auditFinalPdfFlow.js`, the morning check in
 * `services/auditFinalPdfReminder.js`.
 *
 * The words:
 *   complete   the store's list is not empty and every design on it stands
 *              on a matching count: its newest count row of ANY kind is a
 *              `reconciled` row whose book figures equal the stock now.
 *   PDF rows   four kinds of store-level rows on StockTakes (the repository):
 *              pdf_requested · pdf_submitted · pdf_returned · pdf_closed.
 *   owed       the store's newest request (opened, or sent back by an admin)
 *              has no submission and no closing after it.
 *
 * When a request is opened (`decide`), with the period P =
 * AUDIT_PDF_EVERY_DAYS (7):
 *   1. the step is on, the store is audited and not removed;
 *   2. no PDF is owed;
 *   3. the store is complete;
 *   and then
 *   - a store never asked before: its newest standing count is at most F
 *     days old (F = the larger of AUDIT_PDF_FRESH_DAYS and P + 7), so the
 *     first day does not ask for stores counted months ago;
 *   - P ≥ 1, EVERY WEEK (owner, 30-Dec-2026): the store's request day has
 *     come. It comes every P days from the day the last request was OPENED;
 *     the first such day AFTER that request was settled (PDF sent, or closed)
 *     is the next one. Whether anything was counted since does not matter;
 *   - P = 0, at every return to 100%: a standing count is newer than the
 *     store's newest PDF row, and is at most F days old.
 *
 * Days are Lagos calendar days (a stored time is a UTC instant: never its
 * first ten characters, never a multiple of 24 hours). A PDF row whose time
 * cannot be read counts as written today.
 *
 * Every write of a PDF row is made under ONE lock per store on a fresh read,
 * with its id minted before the write (`stockTakesRepository.appendConfirmed`).
 */

const crypto = require('crypto');
const { normDay, todayInLagos } = require('../utils/dates');
const { dayNo, isoOf } = require('../utils/dateRange');
const { runExclusive } = require('../utils/asyncMutex');
const stockTakesRepository = require('../repositories/stockTakesRepository');
const settingsRepository = require('../repositories/settingsRepository');
const auth = require('../middlewares/auth');
const config = require('../config');

const R = stockTakesRepository.PDF_RESULTS;
const MAX_FILES = 5;
const NAME_MAX = 60;

/** The audit flow, required when used (it requires this file too). */
const flow = () => require('../flows/warehouseAuditFlow');

/* ───────────────────────────── settings ───────────────────────────── */

/** The whole number a cell starts with (`7`, `7 days`), else the default. */
function wholeOr(v, dflt, { min = 0, max = Infinity } = {}) {
  const m = String(v === undefined || v === null ? '' : v).trim().match(/^(\d{1,6})/);
  if (!m) return dflt;
  const n = parseInt(m[1], 10);
  return n >= min && n <= max ? n : dflt;
}

/**
 * The five Settings of the step, from a Settings map.
 * @returns {{on: boolean, hour: number, everyDays: number, freshDays: number, tellDays: number}}
 */
function parseSettings(map) {
  const m = map || {};
  const sw = String(m.AUDIT_FINAL_PDF === undefined || m.AUDIT_FINAL_PDF === null ? '' : m.AUDIT_FINAL_PDF).trim();
  return {
    on: !/^(0+|off|no|none|false)$/i.test(sw),
    hour: wholeOr(m.AUDIT_PDF_REMINDER_HOUR, 9, { max: 23 }),
    everyDays: wholeOr(m.AUDIT_PDF_EVERY_DAYS, 7, { max: 366 }),
    freshDays: wholeOr(m.AUDIT_PDF_FRESH_DAYS, 14, { min: 1, max: 3660 }),
    tellDays: wholeOr(m.AUDIT_PDF_TELL_ADMINS_DAYS, 3, { max: 366 }),
  };
}

/**
 * The step's settings. `strict` throws when the Settings sheet cannot be
 * read (a request is never opened on a guess); otherwise the defaults stand.
 */
async function readSettings({ strict = false } = {}) {
  const map = strict ? await settingsRepository.getAllStrict() : await settingsRepository.getAll();
  return parseSettings(map);
}

/** Is the whole step switched on (the audit feature itself, and its Settings switch)? Never throws. */
async function isOn() {
  if (!config.warehouseAudit || !config.warehouseAudit.enabled) return false;
  try { return (await readSettings()).on; } catch (_) { return false; }
}

/* ───────────────────────────── small helpers ───────────────────────────── */

const storeKey = (name) => String(name === undefined || name === null ? '' : name).trim().toLowerCase();
const designKey = (d) => String(d === undefined || d === null ? '' : d).trim().toUpperCase();
const lockKey = (store) => `audit-final-pdf:${storeKey(store)}`;

/** A short tag that names a store on a button (checked against the audit stores at the tap). */
function storeTag(name) {
  return crypto.createHash('sha1').update(storeKey(name)).digest('hex').slice(0, 8);
}

/** The JSON a PDF row keeps in its note cell ({} when it is not one). */
function noteOf(row) {
  const s = String((row && row.note) || '').trim();
  if (!s.startsWith('{')) return {};
  try {
    const o = JSON.parse(s);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (_) { return {}; }
}

/** The instant a row was written, in ms, when its time carries a zone; else null. */
function instantOf(row) {
  const s = String((row && row.audited_at) || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(s) && /(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/** The Lagos calendar day of a row ('YYYY-MM-DD'), or '' when its time cannot be read. */
function rowDay(row) {
  const d = normDay(row && row.audited_at);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
}

/** The day number of a row's Lagos day; `fallbackNo` (today) when it cannot be read. */
function rowDayNo(row, fallbackNo) {
  const d = rowDay(row);
  return d ? dayNo(d) : fallbackNo;
}

/**
 * Which of two rows is newer: by instant, then by day, then by the row's
 * place on the sheet (rows are only ever appended).
 * @returns {number} < 0 when a is older, > 0 when a is newer
 */
function cmpRows(a, b) {
  const ta = instantOf(a);
  const tb = instantOf(b);
  if (ta !== null && tb !== null) {
    if (ta !== tb) return ta < tb ? -1 : 1;
  } else {
    const da = rowDay(a);
    const db = rowDay(b);
    if (da && db && da !== db) return da < db ? -1 : 1;
  }
  return (Number(a && a.rowIndex) || 0) - (Number(b && b.rowIndex) || 0);
}

/** Is this the id of a person the bot can ask (a Telegram id that may still use the bot)? */
function usable(id) {
  const s = String(id === undefined || id === null ? '' : id).trim();
  return /^\d{4,}$/.test(s) && auth.isAllowed(s);
}

/** The rows of one store, split into counts and PDF rows. */
function splitStore(allRows, store) {
  const w = storeKey(store);
  const counts = [];
  const pdf = [];
  for (const r of allRows || []) {
    if (storeKey(r.warehouse) !== w) continue;
    (stockTakesRepository.isPdfRow(r) ? pdf : counts).push(r);
  }
  return { counts, pdf };
}

/* ───────────────────────────── the PDF record ───────────────────────────── */

/**
 * Where a store stands with its final PDF, from its PDF rows.
 *
 *   request   the newest pdf_requested row (the week is counted from it)
 *   owed      a PDF is asked and not yet sent or closed
 *   owedBy    the row that asks now (the request, or an admin's send-back)
 *   asked     the person asked now ('' = nobody could be asked)
 *   settle    the row that settled `request`: a submission that stands, or a closing
 *   lastSub   the newest submission of any request
 *   goodSub   the newest submission that was not sent back
 *   last      the newest PDF row of any kind
 */
function pdfState(pdfRows) {
  const rows = [...(pdfRows || [])].sort(cmpRows);
  const returned = new Set();
  for (const r of rows) {
    if (r.result === R.RETURNED) {
      const n = noteOf(r);
      if (n.sub) returned.add(String(n.sub));
    }
  }
  let request = null;
  let owedBy = null;
  let asked = '';
  let settle = null;
  let lastSub = null;
  let goodSub = null;
  for (const r of rows) {
    const n = noteOf(r);
    if (r.result === R.REQUESTED) {
      request = r; owedBy = r; asked = String(n.ask || ''); settle = null;
    } else if (r.result === R.SUBMITTED) {
      lastSub = r;
      if (!returned.has(String(r.stocktake_id))) goodSub = r;
      if (request) { owedBy = null; settle = r; }
    } else if (r.result === R.RETURNED) {
      if (request) { owedBy = r; asked = String(n.ask || ''); settle = null; }
    } else if (r.result === R.CLOSED) {
      if (request) { owedBy = null; settle = r; }
    }
  }
  return {
    rows, request, owed: !!owedBy, owedBy, asked: owedBy ? asked : '',
    settle, lastSub, goodSub, last: rows.length ? rows[rows.length - 1] : null,
  };
}

/**
 * The first day a NEW request may be opened: the store's request day comes
 * every `period` days from the day its last request was opened, and the next
 * one is the first such day after that request was settled. null = no floor
 * (never asked, or the period is 0).
 * @returns {number|null} a day number (`dateRange.dayNo`)
 */
function nextRequestDay(state, period, todayNo) {
  if (!state || !state.request || !(period >= 1)) return null;
  const opened = rowDayNo(state.request, todayNo);
  const settled = state.settle ? Math.max(opened, rowDayNo(state.settle, todayNo)) : opened;
  return opened + period * (Math.floor((settled - opened) / period) + 1);
}

/* ───────────────────────────── the store's counts ───────────────────────────── */

/**
 * The store's designs against their counts.
 *
 * @param {Array<{design:string, fullBales:number, looseThans:number}>} list  the store's checklist (stock now)
 * @param {Array<object>} counts  the store's count rows (every kind, no PDF rows)
 * @returns {{designs: Array, complete: boolean, standing: Array, newestStanding: object|null,
 *   recount: string[], open: string[], from: string, to: string}}
 *   designs[i] = { design, fullBales, looseThans, row (its newest reconciled row or null),
 *                  matches (that row equals the stock now), superseded (a newer count of
 *                  another kind exists), done }
 */
function snapshot(list, counts) {
  const newestAny = new Map();
  const newestRec = new Map();
  for (const r of counts || []) {
    const k = designKey(r.design);
    if (!k) continue;
    const a = newestAny.get(k);
    if (!a || cmpRows(r, a) > 0) newestAny.set(k, r);
    if (r.result === 'reconciled') {
      const b = newestRec.get(k);
      if (!b || cmpRows(r, b) > 0) newestRec.set(k, r);
    }
  }
  const designs = (list || []).map((d) => {
    const k = designKey(d.design);
    const row = newestRec.get(k) || null;
    const any = newestAny.get(k) || null;
    const matches = !!row && Number(row.sheet_bales) === Number(d.fullBales)
      && Number(row.sheet_bundles) === Number(d.looseThans);
    const superseded = !!row && !!any && any !== row && cmpRows(any, row) > 0;
    return {
      design: d.design, fullBales: Number(d.fullBales) || 0, looseThans: Number(d.looseThans) || 0,
      row, matches, superseded, done: matches && !superseded,
    };
  });
  const complete = designs.length > 0 && designs.every((d) => d.done);
  const standing = designs.filter((d) => d.done).map((d) => d.row);
  let newestStanding = null;
  for (const r of standing) if (!newestStanding || cmpRows(r, newestStanding) > 0) newestStanding = r;
  const days = standing.map(rowDay).filter(Boolean).sort();
  return {
    designs, complete, standing, newestStanding,
    // green on the checklist, and a later count did not match
    recount: designs.filter((d) => d.matches && d.superseded).map((d) => d.design),
    open: designs.filter((d) => !d.matches).map((d) => d.design),
    from: days.length ? days[0] : '',
    to: days.length ? days[days.length - 1] : '',
  };
}

/** The newest `reconciled` row of each design of the store: Map(DESIGN → row). */
function latestMatches(counts) {
  const map = new Map();
  for (const r of counts || []) {
    if (r.result !== 'reconciled') continue;
    const k = designKey(r.design);
    if (!k) continue;
    const prev = map.get(k);
    if (!prev || cmpRows(r, prev) > 0) map.set(k, r);
  }
  return map;
}

/**
 * Did this person send a count that still counts for the next PDF: a
 * design's latest matching count, newer than the store's last submission
 * that was not sent back?
 */
function countedSince(userId, state, counts) {
  const id = String(userId);
  for (const r of latestMatches(counts).values()) {
    if (String(r.auditor) !== id) continue;
    if (!state.goodSub || cmpRows(r, state.goodSub) > 0) return true;
  }
  return false;
}

/** May this person send the PDF that is owed now? The person asked, and anyone whose count since the last PDF still stands. */
function mayAttach(userId, state, counts) {
  if (!state || !state.owed) return false;
  const id = String(userId);
  if (state.asked && state.asked === id) return true;
  return countedSince(id, state, counts);
}

/**
 * Who is asked: the sender of the newest count the store stands on; when
 * that person can no longer be asked, the next newest counter; then the
 * person who sent the last PDF; else nobody ('').
 * @param {(id: string) => boolean} [canAsk]
 */
function personToAsk(snap, state, canAsk = usable) {
  const rows = [...((snap && snap.standing) || [])].sort(cmpRows).reverse();
  for (const r of rows) {
    const id = String(r.auditor || '').trim();
    if (canAsk(id)) return id;
  }
  for (const sub of [state && state.goodSub, state && state.lastSub]) {
    const id = String((sub && sub.auditor) || '').trim();
    if (id && canAsk(id)) return id;
  }
  return '';
}

/**
 * Is a request to be opened now?
 * @param {{settings: object, state: object, snap: object, today?: string, canAsk?: Function}} a
 * @returns {{open: boolean, why?: string, next?: number, ask?: string}}
 *   why: off · owed · incomplete · stale · week · no_new_count
 */
function decide({ settings, state, snap, today, canAsk }) {
  if (!settings || !settings.on) return { open: false, why: 'off' };
  if (state.owed) return { open: false, why: 'owed' };
  if (!snap.complete) return { open: false, why: 'incomplete' };
  const todayNo = dayNo(today || todayInLagos());
  const period = settings.everyDays;
  const fresh = Math.max(settings.freshDays, period + 7);
  const newest = snap.newestStanding;
  const age = newest ? todayNo - rowDayNo(newest, todayNo) : Infinity;
  if (!state.request) {
    if (age > fresh) return { open: false, why: 'stale' };
  } else if (period >= 1) {
    const next = nextRequestDay(state, period, todayNo);
    if (todayNo < next) return { open: false, why: 'week', next };
  } else {
    if (!newest || !state.last || cmpRows(newest, state.last) <= 0) return { open: false, why: 'no_new_count' };
    if (age > fresh) return { open: false, why: 'stale' };
  }
  return { open: true, ask: personToAsk(snap, state, canAsk) };
}

/* ───────────────────────────── reading a store ───────────────────────────── */

/** The audit stores as the audit flow lists them (removed ones left out unless asked). */
async function auditStores({ includeRemoved = false } = {}) {
  return flow()._internals.auditWarehouses({ includeRemoved });
}

/** The audit store a name or key stands for, as the audit spells it; '' when it is not one. */
async function storeNamed(name, { includeRemoved = false } = {}) {
  const k = storeKey(name);
  if (!k) return '';
  return (await auditStores({ includeRemoved })).find((w) => storeKey(w) === k) || '';
}

/** The audit store a button's tag names; '' when none does. */
async function storeByTag(tag, { includeRemoved = true } = {}) {
  const t = String(tag || '');
  return (await auditStores({ includeRemoved })).find((w) => storeTag(w) === t) || '';
}

/**
 * Everything the rules need about one store.
 * @param {string} store
 * @param {{fresh?: boolean, list?: Array}} [opts] fresh = read StockTakes from the sheet now; list = the checklist already loaded
 */
async function readStore(store, { fresh = false, list = null } = {}) {
  const all = fresh ? await stockTakesRepository.getAllFresh() : await stockTakesRepository.getAll();
  const { counts, pdf } = splitStore(all, store);
  const designs = list || await flow()._internals.loadChecklist({ warehouse: store });
  return { store, all, counts, pdf, list: designs, state: pdfState(pdf), snap: snapshot(designs, counts) };
}

/* ───────────────────────────── writing ───────────────────────────── */

/** The fields every PDF row of a store carries. */
async function baseRow(store) {
  let location = '';
  try { location = await flow()._internals.locationOf(store); } catch (_) { /* optional */ }
  return { warehouse: store, location, design: '' };
}

/**
 * Open a request for a store when the rules hold (under the store's lock,
 * on a fresh read). Throws when a sheet cannot be read or the row is not
 * known to be written: the caller tries again later.
 *
 * @param {string} store
 * @param {{by?: string, today?: string}} [opts] by = who caused it (a person's id, or `auto`)
 * @returns {Promise<{opened: boolean, why?: string, row?: object, ask?: string, n?: number, store?: string, next?: number}>}
 */
async function ensureRequest(store, { by = 'auto', today } = {}) {
  if (!config.warehouseAudit || !config.warehouseAudit.enabled) return { opened: false, why: 'off' };
  return runExclusive(lockKey(store), async () => {
    const settings = await readSettings({ strict: true });
    if (!settings.on) return { opened: false, why: 'off' };
    const name = await storeNamed(store);
    if (!name) return { opened: false, why: 'not_audited' };
    const ctx = await readStore(name, { fresh: true });
    const d = decide({ settings, state: ctx.state, snap: ctx.snap, today });
    if (!d.open) return { opened: false, why: d.why, next: d.next, store: name, state: ctx.state };
    const note = { pdf: 1, ask: d.ask, n: ctx.snap.designs.length, from: ctx.snap.from, to: ctx.snap.to };
    const row = await stockTakesRepository.appendConfirmed({
      ...(await baseRow(name)), result: R.REQUESTED, auditor: String(by || 'auto'), note: JSON.stringify(note),
    });
    return { opened: true, row, ask: d.ask, n: note.n, store: name };
  });
}

/** One file as it is kept on the record: Telegram's reference, its unique id, name and size. */
function fileRecord(doc) {
  return {
    id: String(doc.file_id || ''),
    u: String(doc.file_unique_id || doc.file_id || ''),
    name: String(doc.file_name || 'file.pdf').replace(/[\r\n\t]+/g, ' ').trim().slice(0, NAME_MAX) || 'file.pdf',
    size: Number(doc.file_size) || 0,
  };
}

/**
 * Record a submission (under the store's lock, on a fresh read).
 *
 * @param {{store: string, userId: string, files: Array, subId: string}} a  subId = the id minted when Submit was first tapped
 * @returns {Promise<{ok: boolean, why?: string, row?: object, ctx: object, repeated?: boolean}>}
 *   why: not_owed · not_yours. `repeated` = this very submission was already on the sheet.
 */
async function submit({ store, userId, files, subId }) {
  return runExclusive(lockKey(store), async () => {
    const ctx = await readStore(store, { fresh: true });
    const mine = ctx.pdf.find((r) => r.result === R.SUBMITTED && String(r.stocktake_id) === String(subId));
    if (mine) return { ok: true, row: mine, ctx, repeated: true };
    if (!ctx.state.owed) return { ok: false, why: 'not_owed', ctx };
    if (!mayAttach(userId, ctx.state, ctx.counts)) return { ok: false, why: 'not_yours', ctx };
    const note = {
      pdf: 1,
      req: String(ctx.state.request.stocktake_id),
      files: (files || []).slice(0, MAX_FILES),
      rows: ctx.snap.designs.map((d) => d.row && String(d.row.stocktake_id)).filter(Boolean),
    };
    const row = await stockTakesRepository.appendConfirmed({
      ...(await baseRow(store)), stocktake_id: String(subId), result: R.SUBMITTED,
      auditor: String(userId), note: JSON.stringify(note),
    });
    return { ok: true, row, ctx };
  });
}

/** Find one PDF row by its id on a fresh read: { row, store } or null. */
async function findPdfRow(id) {
  const all = await stockTakesRepository.getAllFresh();
  const row = all.find((r) => stockTakesRepository.isPdfRow(r) && String(r.stocktake_id) === String(id));
  return row ? { row, store: row.warehouse } : null;
}

/** Is this an admin of the Railway list (the only admins of this step)? */
function isEnvAdmin(id) {
  return (config.access.adminIds || []).map(String).includes(String(id));
}

/**
 * An admin asks for a new PDF.
 * @returns {Promise<{ok: boolean, why?: string, by?: string, row?: object, store?: string, submitter?: string}>}
 *   why: not_admin · gone · own · newer · already
 */
async function sendBack({ subId, adminId, why }) {
  if (!isEnvAdmin(adminId)) return { ok: false, why: 'not_admin' };
  const found = await findPdfRow(subId);
  if (!found || found.row.result !== R.SUBMITTED) return { ok: false, why: 'gone' };
  const store = found.store;
  return runExclusive(lockKey(store), async () => {
    const ctx = await readStore(store, { fresh: true });
    const sub = ctx.pdf.find((r) => r.result === R.SUBMITTED && String(r.stocktake_id) === String(subId));
    if (!sub) return { ok: false, why: 'gone' };
    const again = ctx.pdf.find((r) => r.result === R.RETURNED && String(noteOf(r).sub) === String(subId));
    if (again) return { ok: false, why: 'already', by: String(again.auditor), store };
    if (!ctx.state.last || String(ctx.state.last.stocktake_id) !== String(subId)) return { ok: false, why: 'newer', store };
    const others = (config.access.adminIds || []).map(String).filter((a) => a !== String(adminId));
    if (String(sub.auditor) === String(adminId) && others.length) return { ok: false, why: 'own', store };
    const row = await stockTakesRepository.appendConfirmed({
      ...(await baseRow(store)), result: R.RETURNED, auditor: String(adminId),
      note: JSON.stringify({ pdf: 1, sub: String(subId), ask: String(sub.auditor), why: String(why || '') }),
    });
    return { ok: true, row, store, submitter: String(sub.auditor), n: noteOf(ctx.state.request).n || ctx.snap.designs.length };
  });
}

/**
 * End a request without a PDF.
 * @param {{requestId: string, by: string, why: string, auto?: boolean}} a  auto = the morning check (no admin needed)
 * @returns {Promise<{ok: boolean, why?: string, row?: object, store?: string, asked?: string}>}
 *   why: not_admin · gone · settled
 */
async function close({ requestId, by, why, auto = false }) {
  if (!auto && !isEnvAdmin(by)) return { ok: false, why: 'not_admin' };
  const found = await findPdfRow(requestId);
  if (!found || found.row.result !== R.REQUESTED) return { ok: false, why: 'gone' };
  const store = found.store;
  return runExclusive(lockKey(store), async () => {
    const all = await stockTakesRepository.getAllFresh();
    const state = pdfState(splitStore(all, store).pdf);
    if (!state.owed || !state.request || String(state.request.stocktake_id) !== String(requestId)) {
      return { ok: false, why: 'settled', store, state };
    }
    const row = await stockTakesRepository.appendConfirmed({
      ...(await baseRow(store)), result: R.CLOSED, auditor: auto ? 'auto' : String(by),
      note: JSON.stringify({ pdf: 1, req: String(requestId), why: String(why || '') }),
    });
    return { ok: true, row, store, asked: state.asked };
  });
}

module.exports = {
  R, MAX_FILES,
  // settings
  parseSettings, readSettings, isOn,
  // pure rules
  storeKey, storeTag, noteOf, instantOf, rowDay, rowDayNo, cmpRows, splitStore,
  pdfState, nextRequestDay, snapshot, latestMatches, countedSince, mayAttach, personToAsk, decide, usable,
  isEnvAdmin, fileRecord,
  // reading
  auditStores, storeNamed, storeByTag, readStore, findPdfRow,
  // writing
  ensureRequest, submit, sendBack, close,
  _internals: { lockKey, wholeOr, isoOf },
};
