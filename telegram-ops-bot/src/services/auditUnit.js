'use strict';

/**
 * auditUnit — AUD-D2 (owner, 05-Dec-2026).
 *
 * "In the case of stores present in Lagos … the reconciliation audit report,
 * the audit delta … must be counted in bales unless and otherwise there is
 * any design where it is opened and entered as Bales + bundles (thans) …
 * Make a thumb rule which will only get toggled for any store by two admin
 * approvals." On the layout shown to him: "Go with all your recommendations".
 *
 * THE RULE. The unit the admins' audit delta card ARRIVES in:
 *
 *   a store in Kano        thans
 *   a store anywhere else  bales
 *
 * The city is the one the audit tile groups the store under
 * (`warehouseAuditFlow.locationOf`: Settings `LOCATION.<store>`, else a name
 * containing "kano" is Kano and every other store is Lagos), so a new store
 * follows its city without anyone setting anything.
 *
 * ONE STORE can be moved to the other unit: a Settings row
 * `AUDIT_UNIT.<store>` = `bales` | `thans`. The bot writes that row in one
 * place only, the executor of an approved `set_audit_unit` request (one
 * admin asks, a different admin approves). A row with any other value, an
 * empty cell, or no row = the rule.
 *
 * What the unit changes: the view the audit delta card arrives in
 * (`bales` → the bales view, `thans` → the thans view). Nothing else: not
 * the count, not the match / recount decision, not what the auditor is told,
 * not the 🚩 flag card, not the chip on the card, not Deep inspect
 * (`AUDIT_MODE.<store>`), not 📐 Display Units and no sale screen.
 *
 * A Settings read that fails answers the in-code defaults, which hold no
 * such row: the card then follows the rule. The card always goes out.
 */

const logger = require('../utils/logger');
const config = require('../config');
const auth = require('../middlewares/auth');

// Resolved at call time: the offline harnesses swap repositories in the
// require cache per test.
const settingsRepo = () => require('../repositories/settingsRepository');
const queueRepo = () => require('../repositories/approvalQueueRepository');
const auditRepo = () => require('../repositories/auditLogRepository');

const crypto = require('crypto');

const KEY_PREFIX = 'AUDIT_UNIT.';
const UNITS = Object.freeze(['bales', 'thans']);
/** The request two admins stand behind (risk/evaluate: ALWAYS + DUAL). */
const ACTION = 'set_audit_unit';
// A boilerplate sentence on purpose: the admins' card prints a reason line
// only when it says something about THIS request (CARD-9).
const RISK_REASON = 'A change of a store\'s audit report unit requires admin approval.';

/** One spelling of a store's name: case, outer and doubled spaces ignored. */
function normStore(name) {
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim().toLowerCase();
}

/** What a typed cell means: 'bales' | 'thans' | null (anything else). */
function parseUnit(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  if (s === 'bales' || s === 'bale' || s === 'b') return 'bales';
  if (s === 'thans' || s === 'than' || s === 't') return 'thans';
  return null;
}

/** The thumb rule: a store in Kano is counted in thans, any other in bales. */
function ruleFor(city) {
  return /kano/i.test(String(city || '')) ? 'thans' : 'bales';
}

/**
 * A short tag of a store's name for a button: the Ask button names the
 * store it was drawn for, so a card left on screen from an earlier visit
 * can never ask for the store the admin is looking at now.
 */
function storeTag(store) {
  return crypto.createHash('sha1').update(normStore(store)).digest('hex').slice(0, 6);
}

/** The other unit. */
function other(unit) {
  return unit === 'thans' ? 'bales' : 'thans';
}

/** The view of the delta card a unit arrives in. */
function viewFor(unit) {
  return unit === 'thans' ? 't' : 'b';
}

/** Is this Settings key a row for `store`? Any spelling of the prefix and the name. */
function isKeyFor(key, store) {
  const k = String(key || '');
  if (k.slice(0, KEY_PREFIX.length).toUpperCase() !== KEY_PREFIX) return false;
  const want = normStore(store);
  return !!want && normStore(k.slice(KEY_PREFIX.length)) === want;
}

/**
 * The store's own row in a Settings map, or null. One spelling repeated in
 * the sheet: its last row wins, as everywhere in Settings. Two SPELLINGS of
 * one store that disagree (typed by hand): the spelling that comes later in
 * the map decides, and a spelling keeps the place of its first row. An
 * approval writes every spelling in that same order (`write`), so a write
 * that stops half-way leaves the deciding row unwritten: the unit has then
 * not moved, and the next Approve brings the rows into line.
 * @returns {{unit: 'bales'|'thans', key: string}|null}
 */
function overrideIn(settings, store) {
  let hit = null;
  for (const [key, value] of Object.entries(settings || {})) {
    if (!isKeyFor(key, store)) continue;
    const unit = parseUnit(value);
    if (unit) hit = { unit, key };
  }
  return hit;
}

/**
 * The unit a store's audit report arrives in, and where it comes from.
 * Never throws: an unreadable Settings sheet is the rule.
 * @param {string} store
 * @param {{city?: string}} [opts] the city the audit tile groups the store under
 * @returns {Promise<{store: string, city: string, rule: 'bales'|'thans',
 *   unit: 'bales'|'thans', source: 'rule'|'store', key: string|null}>}
 */
async function resolve(store, { city } = {}) {
  let settings = null;
  try {
    settings = await settingsRepo().getAll();
  } catch (e) {
    logger.warn(`auditUnit.resolve: Settings unavailable, using the rule for ${store}: ${e.message}`);
  }
  return answer(settings, store, city);
}

/**
 * The same answer for a screen that lets an admin ACT on it (the unit card,
 * the Ask): a Settings sheet that cannot be read THROWS here, so the card
 * never shows the city's rule as the unit in force when it does not know.
 * The delta card keeps the lenient `resolve`: it must always go out.
 */
async function resolveStrict(store, { city } = {}) {
  return answer(await settingsRepo().getAllStrict(), store, city);
}

function answer(settings, store, city) {
  const town = String(city || '').trim();
  const rule = ruleFor(town);
  const own = overrideIn(settings, store);
  return {
    store: String(store || ''), city: town, rule,
    unit: own ? own.unit : rule, source: own ? 'store' : 'rule', key: own ? own.key : null,
  };
}

/* ── the switch: one admin asks, a different admin approves ─────────── */

/**
 * The admins who could approve a request raised by `userId`: the approval
 * handler accepts an Approve tap from the Railway ADMIN_IDS only, and never
 * from the admin who asked. None = nobody could ever approve it.
 */
function approversFor(userId) {
  return (config.access.adminIds || []).map(String).filter((id) => id !== String(userId));
}

/**
 * Why this pair may NOT move a store, or '' when it may. Two different
 * admins: the queue lets a sole admin approve their own request, and this
 * setting never changes on one admin's word.
 */
function pairProblem({ requestedBy, approvedBy }) {
  const a = String(requestedBy || '').trim();
  const b = String(approvedBy || '').trim();
  if (!a || !b) return 'The audit report unit of a store changes only with the admin who asked and the admin who approved.';
  if (a === b) return 'The audit report unit of a store changes only with two different admins: the admin who asked cannot be the one who approves.';
  if (!auth.isAdmin(a)) return 'Only an admin can ask to change the audit report unit of a store.';
  if (!auth.isAdmin(b)) return 'Only an admin can approve a change of the audit report unit of a store.';
  return '';
}

/** `IDUMOTA: bales → thans` — the request in one line. */
function changeLine(aj) {
  const a = aj || {};
  const to = parseUnit(a.unit) || '?';
  const from = parseUnit(a.unit_before) || (to === '?' ? '?' : other(to));
  return `${String(a.warehouse || '?').trim() || '?'}: ${from} → ${to}`;
}

/**
 * The card the other admins are sent and 🛂 Approvals rebuilds from the row:
 * what is being signed, in two lines.
 */
function approvalSummary(aj) {
  return `📐 Audit report unit\n${changeLine(aj)}`;
}

/** The fields of a `set_audit_unit` request. */
function payloadFor({ store, from, to, city, requesterName }) {
  return {
    action: ACTION, warehouse: String(store || '').trim(), unit: to, unit_before: from,
    city: String(city || ''), requester_name: String(requesterName || ''),
  };
}

/**
 * The request still waiting for this store, if any.
 * @returns {Promise<{requestId: string, user: string, unit: string|null, createdAt: string}|null>}
 *   null = none open. THROWS when the queue cannot be read: a caller must
 *   not take "could not be read" for "nothing is waiting".
 */
async function findOpen(store) {
  const want = normStore(store);
  const pending = await queueRepo().getAllPending();
  const hit = (pending || [])
    .filter((r) => r && r.actionJSON && r.actionJSON.action === ACTION && normStore(r.actionJSON.warehouse) === want)
    .sort((x, y) => String(x.createdAt || '').localeCompare(String(y.createdAt || '')))[0];
  if (!hit) return null;
  return {
    requestId: String(hit.requestId), user: String(hit.user || ''),
    unit: parseUnit(hit.actionJSON.unit), createdAt: hit.createdAt || '',
  };
}

/**
 * Write the store's unit: its own Settings row(s), and nothing else on the
 * sheet. A row the store already has, under any spelling, is the row that
 * is written; a store with none gets `AUDIT_UNIT.<store>`. Throws when the
 * sheet cannot be read or written (the caller refuses the approval).
 * @returns {Promise<{keys: string[], unit: 'bales'|'thans', before: 'bales'|'thans'|null}>}
 *   `before`: what the store's own row said before the write (null = no row)
 */
async function write(store, unit) {
  const u = parseUnit(unit);
  const name = String(store == null ? '' : store).replace(/\s+/g, ' ').trim();
  if (!u) throw new Error(`"${unit}" is not a unit`);
  if (!name) throw new Error('no store was named');
  const repo = settingsRepo();
  repo.invalidateCache();
  const settings = await repo.getAllStrict();
  const before = overrideIn(settings, name);
  const own = Object.keys(settings).filter((k) => isKeyFor(k, name));
  const keys = own.length ? own : [`${KEY_PREFIX}${name}`];
  // In the map's own order: the spelling that decides is written last.
  for (const key of keys) await repo.set(key, u);
  return { keys, unit: u, before: before ? before.unit : null };
}

/** Does the store's row say `unit` now? A fresh read; false when it cannot be read. */
async function rowSays(store, unit) {
  try {
    const repo = settingsRepo();
    repo.invalidateCache();
    const own = overrideIn(await repo.getAllStrict(), store);
    return !!own && own.unit === unit;
  } catch (_) { return false; }
}

/**
 * The approved request, applied. Called by the executor
 * (inventoryService.executeApprovedAction), which marks the request approved
 * after this returns ok. Applies the REQUESTED end state, so a second
 * Approve after a half-finished one changes nothing twice.
 * @returns {Promise<{ok: true, note: string, keys: string[]}|{ok: false, message: string}>}
 */
async function applyApproved({ requestId, aj, requestedBy, approvedBy }) {
  const a = aj || {};
  const problem = pairProblem({ requestedBy, approvedBy });
  if (problem) return { ok: false, message: `Nothing was changed. ${problem}` };
  const to = parseUnit(a.unit);
  const store = String(a.warehouse == null ? '' : a.warehouse).replace(/\s+/g, ' ').trim();
  if (!to || !store) return { ok: false, message: 'Nothing was changed: this request names no store or no unit. Reject it and ask again from 🔍 Warehouse Audit.' };
  let res;
  try {
    res = await write(store, to);
  } catch (e) {
    logger.error(`auditUnit.applyApproved ${requestId}: Settings write failed: ${e.message}`);
    // An answer can be lost on the way back from a write that landed: read
    // the row again before saying nothing changed. (Half of two spellings
    // written is not "landed": the deciding row is written last.)
    if (!(await rowSays(store, to))) {
      return {
        ok: false,
        message: `The audit report of ${store} has not changed: the Settings sheet could not be written right now (${e.message}). `
          + 'The request is still waiting. Approve it again from 🛂 Approvals in a minute.',
      };
    }
    res = { keys: [], unit: to, before: undefined };
  }
  const line = changeLine(a);
  // What the store was in before this approval: its own row, else its
  // city's rule. Unknown (no row, no city on the request) counts as a change.
  const was = res.before === undefined ? null : (res.before || (a.city ? ruleFor(a.city) : null));
  const changed = was !== to;
  try {
    await auditRepo().append('audit_unit_changed',
      { requestId, store, from: was || parseUnit(a.unit_before) || other(to), to, changed, requestedBy: String(requestedBy), approvedBy: String(approvedBy), keys: res.keys },
      String(approvedBy));
  } catch (e) { logger.warn(`auditUnit: audit line for ${requestId} failed: ${e.message}`); }
  // A request that asks for the unit the store is already in (the row was
  // typed by hand since, or an earlier request did it) moves nothing: the
  // row is written all the same, and nobody is told "changed".
  if (!changed) return { ok: true, keys: res.keys, changed: false, note: `📐 ${store}: the audit report was already in ${to}. Nothing changed.` };
  // Every admin learns it changed, and who the two were. The two who signed
  // are told by the approval itself (the note below).
  try {
    const cards = require('./approvalCards');
    const [asked, approved] = await Promise.all([
      cards.resolveUserLabel(requestedBy).catch(() => String(requestedBy)),
      cards.resolveUserLabel(approvedBy).catch(() => String(approvedBy)),
    ]);
    await require('./adminNotice').tell(
      `📐 Audit report unit changed · ${cards.shortRequestRef(requestId)}\n${line}\nAsked by ${asked} · approved by ${approved}\nOnly the audit report of this store changes.`,
      { except: [requestedBy, approvedBy] });
  } catch (e) { logger.warn(`auditUnit: admins' notice for ${requestId} failed: ${e.message}`); }
  return { ok: true, keys: res.keys, changed: true, note: `📐 ${store}: the audit report now arrives in ${to}.` };
}

module.exports = {
  KEY_PREFIX, UNITS, ACTION, RISK_REASON,
  normStore, parseUnit, ruleFor, other, viewFor, storeTag, isKeyFor, overrideIn, resolve, resolveStrict,
  approversFor, pairProblem, changeLine, approvalSummary, payloadFor, findOpen, write, applyApproved,
};
