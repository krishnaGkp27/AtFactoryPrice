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
 * approval writes every spelling (`write`); after a write that stopped
 * half-way the row is read again to learn whether the unit in force moved,
 * and the next Approve brings the rows into line.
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

/** A store's name as it is written into a key: outer and doubled spaces removed. */
function cleanName(store) {
  return String(store == null ? '' : store).replace(/\s+/g, ' ').trim();
}

/**
 * What an approval is about to write, from a FRESH read of the Settings
 * sheet: the store's own row(s) under whatever spelling they have, else one
 * new `AUDIT_UNIT.<store>`; and what the store's row says now. Throws when
 * the sheet cannot be read.
 * @returns {Promise<{name: string, before: 'bales'|'thans'|null, keys: string[]}>}
 */
async function plan(store) {
  const name = cleanName(store);
  if (!name) throw new Error('no store was named');
  const repo = settingsRepo();
  repo.invalidateCache();
  const settings = await repo.getAllStrict();
  const own = overrideIn(settings, name);
  const have = Object.keys(settings).filter((k) => isKeyFor(k, name));
  return { name, before: own ? own.unit : null, keys: have.length ? have : [`${KEY_PREFIX}${name}`] };
}

/**
 * Write the store's unit: its own Settings row(s), and nothing else on the
 * sheet. One cell per row, in the map's own order. With two spellings of
 * one store the unit in force moves at ONE of those writes (the first that
 * touches the deciding spelling or a spelling after it): a write that stops
 * before it has moved nothing, one that stops after it has moved the store.
 * Throws when the sheet cannot be read or written.
 * @returns {Promise<{keys: string[], unit: 'bales'|'thans', before: 'bales'|'thans'|null}>}
 *   `before`: what the store's own row said before the write (null = no row)
 */
async function write(store, unit) {
  const u = parseUnit(unit);
  if (!u) throw new Error(`"${unit}" is not a unit`);
  const p = await plan(store);
  for (const key of p.keys) await settingsRepo().set(key, u);
  return { keys: p.keys, unit: u, before: p.before };
}

/** What the store's row says now, on a fresh read; `read: false` when it cannot be read. */
async function rowNow(store) {
  try {
    const repo = settingsRepo();
    repo.invalidateCache();
    const own = overrideIn(await repo.getAllStrict(), store);
    return { read: true, unit: own ? own.unit : null };
  } catch (_) { return { read: false, unit: null }; }
}

const STILL_WAITING = 'The request is still waiting. Approve it again from 🛂 Approvals in a minute.';
/**
 * What the approving admin is told when the unit was applied but the request
 * itself could not be marked approved (the executor's last write): a plain
 * Approve finishes it, because applying the same request again changes
 * nothing twice. (The executor's general wording names a "Mark as done"
 * button that only a sale has.)
 */
const AFTER_APPLY_HINT = 'Wait one minute, then tap ✅ Approve again from 🛂 Approvals: it closes the request and changes nothing twice.';
// Requests whose change this process has announced (the request row carries
// the same fact as `applyTried.told`, for after a restart).
const _told = new Set();
// Admins whose Approve of a request got past the two-admin check, as far as
// this process has seen them. The request's own mark keeps the same for
// after a restart (`applyTried.by`, then `applyTried.also`), except for an
// Approve that failed before anything could be marked.
const _tried = new Map(); // requestId → Set<admin id>

function noteTried(requestId, adminId) {
  const key = String(requestId);
  if (!_tried.has(key)) _tried.set(key, new Set());
  _tried.get(key).add(String(adminId));
}

/** The admins a request's mark names, first one first: `by`, then `also`. */
function markedApprovers(mark) {
  const ids = [];
  const push = (id) => { const v = String(id == null ? '' : id).trim(); if (v && !ids.includes(v)) ids.push(v); };
  if (mark) {
    push(mark.by);
    for (const id of (Array.isArray(mark.also) ? mark.also : [])) push(id);
  }
  return ids;
}

/** `A`, `A and B`, `A, B and C`. */
function listOf(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The approved request, applied. Called by the executor
 * (inventoryService.executeApprovedAction), which marks the request approved
 * after this returns ok. Applies the REQUESTED end state, so a second
 * Approve after a half-finished one changes nothing twice.
 *
 * Whether the store CHANGED (and so whether every admin is told) is judged
 * against the unit the store was in before this request FIRST tried to
 * write. That unit is kept on the request itself (`applyTried.was`, with
 * the admin whose Approve it was, `by`) before the first write: a write
 * whose outcome could not be learned (an answer lost, and the read-back
 * failing too) is then still announced by the Approve that follows it. And
 * it is announced ONCE: the request also notes that the admins were told
 * (`applyTried.told`), so an Approve repeated after the setting was written
 * (the request could not be marked approved) does not tell them again.
 *
 * A request that an earlier Approve has already WRITTEN can always be
 * closed: when the pair is no longer two different admins (the asker has
 * left the admin list since, or is the only admin left) and the store's row
 * already says the requested unit, this Approve writes nothing and closes
 * the request. The mark is written only after a valid pair was checked, so
 * nothing moves on one admin's word; and with the reject guard below this
 * service leaves no request that it will neither apply nor let be rejected.
 *
 * `afterClosed` (a function, or null) is for the executor to call once the
 * request IS marked approved: it tells every admin whose earlier Approve
 * could not be finished how it ended. Sent from here it would go out before
 * the request is closed, and again on every retry.
 * @returns {Promise<{ok: true, note: string, keys: string[], changed: boolean,
 *   afterClosed: (function(): Promise<void>)|null}|{ok: false, message: string}>}
 */
async function applyApproved({ requestId, aj, requestedBy, approvedBy }) {
  const a = aj || {};
  const to = parseUnit(a.unit);
  const store = cleanName(a.warehouse);
  const mark = a.applyTried && typeof a.applyTried === 'object' ? a.applyTried : null;
  const problem = pairProblem({ requestedBy, approvedBy });
  if (problem) {
    if (mark && to && store && parseUnit(mark.was) !== to) {
      const now = await rowNow(store);
      if (!now.read) {
        // Not the pair's sentence: that would read as "this can never be approved".
        return {
          ok: false,
          message: `Nothing was changed: the Settings sheet could not be read right now, so it is not known whether an earlier Approve of this request already moved the audit report of ${store}. ${STILL_WAITING}`,
        };
      }
      if (now.unit === to) {
        return finish({ requestId, a, store, to, was: parseUnit(mark.was), mark, keys: [], requestedBy, approvedBy, closingOnly: true });
      }
    }
    return { ok: false, message: `Nothing was changed. ${problem}` };
  }
  if (!to || !store) return { ok: false, message: 'Nothing was changed: this request names no store or no unit. Reject it and ask again from 🔍 Warehouse Audit.' };
  // A valid pair's Approve has begun. However it ends, whoever closes the
  // request can tell this admin (see `finish`).
  noteTried(requestId, approvedBy);

  // 1. What the sheet says now. Nothing has been written yet.
  let p;
  try { p = await plan(store); } catch (e) {
    logger.error(`auditUnit.applyApproved ${requestId}: Settings read failed: ${e.message}`);
    return { ok: false, message: `The audit report of ${store} has not changed: the Settings sheet could not be read right now (${e.message}). ${STILL_WAITING}` };
  }

  // 2. The unit the store was in before this request first tried: its own
  //    row, else its city's rule; unknown (no row, no city) counts as a change.
  const was = mark ? parseUnit(mark.was) : (p.before || (a.city ? ruleFor(a.city) : null));
  if (!mark) {
    try {
      const saved = await queueRepo().updateActionJSON(requestId, { applyTried: { was: was || '', at: new Date().toISOString(), by: String(approvedBy) } });
      if (!saved) throw new Error('the request is not on the sheet');
    } catch (e) {
      logger.error(`auditUnit.applyApproved ${requestId}: the request could not be marked: ${e.message}`);
      return { ok: false, message: `The audit report of ${store} has not changed: the request could not be marked right now (${e.message}). ${STILL_WAITING}` };
    }
  }
  // 2b. A later admin's Approve of a request already marked is noted on the
  //     request too (`also`), so the admin is still known after a restart.
  //     Best-effort: this process remembers either way.
  let markNow = mark;
  if (mark && !markedApprovers(mark).includes(String(approvedBy))) {
    markNow = { ...mark, also: [...markedApprovers(mark).slice(mark.by ? 1 : 0), String(approvedBy)] };
    try {
      const saved = await queueRepo().updateActionJSON(requestId, { applyTried: markNow });
      if (!saved) throw new Error('the request is not on the sheet');
    } catch (e) { logger.warn(`auditUnit.applyApproved ${requestId}: a later approver could not be noted on the request: ${e.message}`); }
  }

  // 3. The write. After an error the row is read once more: a write can
  //    land although its answer was an error.
  try {
    for (const key of p.keys) await settingsRepo().set(key, to);
  } catch (e) {
    logger.error(`auditUnit.applyApproved ${requestId}: Settings write failed: ${e.message}`);
    const now = await rowNow(store);
    if (!now.read) {
      return {
        ok: false,
        message: `It is not known whether the audit report of ${store} changed: the Settings sheet could not be written or read back right now (${e.message}). `
          + `${STILL_WAITING} Approving again changes nothing twice.`,
      };
    }
    if (now.unit !== to) {
      return { ok: false, message: `The audit report of ${store} has not changed: the Settings sheet could not be written right now (${e.message}). ${STILL_WAITING}` };
    }
  }
  return finish({ requestId, a, store, to, was, mark: markNow, keys: p.keys, requestedBy, approvedBy });
}

/**
 * The store's row says the requested unit: the audit line, the notice, the
 * note. `mark` is the request's mark as this Approve found it (null on a
 * first attempt), with this admin added when it is a later one.
 * `closingOnly`: this Approve is not a valid pair's, it only closes what a
 * valid pair's Approve wrote.
 *
 * One change is ONE audit line that counts and ONE notice to the admins,
 * however many Approves it took: once the admins were told (`mark.told`, or
 * this process remembers it), a later Approve of the same request writes a
 * line marked `repeat` and tells nobody again. Nothing here says whose write
 * landed, and nothing says the request is closed: an earlier Approve that
 * answered with an error may or may not have written the row, and the
 * request is closed only when the executor has marked it approved.
 */
async function finish({ requestId, a, store, to, was, mark, keys, requestedBy, approvedBy, closingOnly = false }) {
  const line = changeLine(a);
  const changed = was !== to;
  const me = String(approvedBy);
  const announced = !!(mark && mark.told) || _told.has(String(requestId));
  // The admins whose Approve got past the two-admin check, first one first.
  const marked = markedApprovers(mark);
  const firstBy = marked[0] || me;
  // Every admin whose EARLIER Approve could not be finished: each read an error then.
  const earlier = [...new Set([...marked, ...(_tried.get(String(requestId)) || [])])].filter((id) => id !== me);
  try {
    await auditRepo().append('audit_unit_changed',
      {
        requestId, store, from: was || parseUnit(a.unit_before) || other(to), to, changed,
        ...(announced ? { repeat: true } : {}),
        requestedBy: String(requestedBy), approvedBy: me, keys,
      },
      me);
  } catch (e) { logger.warn(`auditUnit: audit line for ${requestId} failed: ${e.message}`); }
  const cards = require('./approvalCards');
  const ref = cards.shortRequestRef(requestId);
  const label = (id) => cards.resolveUserLabel(id).catch(() => String(id));
  // A request that asks for the unit the store was already in (the row was
  // typed by hand since it was raised) moves nothing: the row is written
  // all the same, and nobody is told "changed".
  const note = changed
    ? `📐 ${store}: the audit report now arrives in ${to}.`
    : `📐 ${store}: the audit report was already in ${to}. Nothing changed.`;
  // When this Approve closes the request, each of them is told how it
  // ended: by the executor, after the request is marked approved.
  const afterClosed = earlier.length
    ? async () => {
      try {
        await require('./adminNotice').tell(
          `${note}\nYou approved ${ref} earlier and it could not be finished then; ${await label(me)} has now closed it.`,
          { only: earlier });
      } catch (e) { logger.warn(`auditUnit: line to the earlier approvers of ${requestId} failed: ${e.message}`); }
    }
    : null;
  if (!changed) return { ok: true, keys, changed: false, note, afterClosed };
  // Every admin learns it changed, and which admins approved it, once. The
  // asker and this admin are told by the approval itself (the note).
  if (!announced) {
    try {
      // An Approve that only closes is not an approval of the change, and is not named.
      const approvers = [...new Set([...marked, ...(closingOnly ? [] : [me])])];
      const [asked, ...names] = await Promise.all([requestedBy, ...(approvers.length ? approvers : [me])].map(label));
      await require('./adminNotice').tell(
        `📐 Audit report unit changed · ${ref}\n${line}\nAsked by ${asked} · approved by ${listOf(names)}\nOnly the audit report of this store changes.`,
        { except: [...new Set([requestedBy, me].map(String))] });
      _told.add(String(requestId));
      // Best-effort: the request remembers it across a restart.
      try {
        await queueRepo().updateActionJSON(requestId, {
          applyTried: { ...(mark || {}), was: was || '', at: (mark && mark.at) || new Date().toISOString(), by: firstBy, told: true },
        });
      } catch (e) { logger.warn(`auditUnit: could not note on ${requestId} that the admins were told: ${e.message}`); }
    } catch (e) { logger.warn(`auditUnit: admins' notice for ${requestId} failed: ${e.message}`); }
  }
  return { ok: true, keys, changed: true, note, afterClosed };
}

/**
 * May this waiting request be REJECTED? Not once an Approve of it has moved
 * the store: an Approve that wrote the setting but could not finish (its
 * answer lost, or the request not marked approved) leaves the request
 * waiting with the store already in the new unit. Rejecting it then would
 * leave the store moved with no approved request and nobody told; ✅ Approve
 * closes it and announces it (applyApproved closes such a request whoever
 * the admins are by then, so this guard leaves no dead end). A request no
 * Approve ever tried to write, or one whose store is not in the new unit,
 * is rejected as any other.
 * @returns {Promise<{ok: true}|{ok: false, message: string}>}
 */
async function rejectable({ aj }) {
  const a = aj || {};
  const mark = a.applyTried && typeof a.applyTried === 'object' ? a.applyTried : null;
  const to = parseUnit(a.unit);
  const store = cleanName(a.warehouse);
  if (!mark || !to || !store) return { ok: true };
  if (parseUnit(mark.was) === to) return { ok: true }; // the store was already there: nothing was moved
  const now = await rowNow(store);
  if (!now.read) {
    return {
      ok: false,
      message: `an earlier Approve of this request tried to move the audit report of ${store} to ${to}, and the Settings sheet cannot be read right now to see whether it did. Nothing was rejected. Try again in a minute.`,
    };
  }
  if (now.unit !== to) return { ok: true };
  return {
    ok: false,
    message: `the audit report of ${store} is already in ${to}, the unit this request asks for, and an earlier Approve of this request tried to write it. Nothing was rejected. Approve it from 🛂 Approvals to close it; to move the store back, ask again from 🔍 Warehouse Audit.`,
  };
}

module.exports = {
  KEY_PREFIX, UNITS, ACTION, RISK_REASON, AFTER_APPLY_HINT,
  normStore, parseUnit, ruleFor, other, viewFor, storeTag, isKeyFor, overrideIn, resolve, resolveStrict,
  approversFor, pairProblem, changeLine, approvalSummary, payloadFor, findOpen, plan, write, applyApproved, rejectable,
};
