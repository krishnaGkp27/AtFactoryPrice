'use strict';

/**
 * approverStamp — APR-1. Who actually released a request?
 *
 * The ApprovalQueue's Status cell is flipped by whoever happened to complete
 * the last step, and on two of the highest-value actions that person is NOT
 * the approver:
 *
 *   • a TRANSFER is flipped to approved by the destination RECEIVER
 *     confirming goods arrived (transferService.confirmReceipt);
 *   • a SUPPLY REQUEST is flipped by the assigned DISPATCH hand accepting
 *     the job (approvalEvents.handleSupplyAccept).
 *
 * Both are non-admins. Filling an "Approver" column from the caller would put
 * a warehouse hand's name against stock movements as the signing authority —
 * worse than a blank cell, because it manufactures a false audit trail on
 * exactly the rows an audit would look at first. So the approver is resolved
 * from the request's OWN record, per action, and the caller's id is only ever
 * the fallback for the paths where the caller genuinely is the decider.
 *
 * The dual-admin pair is the other trap. The first tap is written to
 * `actionJSON.approvals`, but the FINAL tap never was — control leaves the
 * bookkeeping branch as soon as the requirement is satisfied. So a completed
 * dual approval recorded admin #1 and lost admin #2, and a dual action raised
 * BY an admin (which needs one more signature, not two) recorded neither.
 * `labelFor` merges the stored first signature with the deciding actor, so
 * the column shows the whole pair — the §14 rule that a claim of two admins
 * must be backed by two recorded admins, not by a comment.
 *
 * Display-only: nothing reads this back to gate anything. Approval policy
 * stays entirely in risk/evaluate.js.
 */

const logger = require('../utils/logger');

/** Ids that name a system actor rather than a person. */
const SYSTEM_ACTORS = new Set(['system', 'bot', '']);
/** How the approvers of one request are joined in the Approver cell. */
const PAIR_JOIN = ' + ';
/**
 * The joins a stored approver text may hold: ' + ' (the queue's Approver
 * cell) and ' ‖ ' (a payment row's approved_by). Captured, so a text that
 * is split on it joins back exactly as it was.
 */
const PAIR_SPLIT_RE = /( \+ | ‖ )/;
/** A part that is nothing but a Telegram id (a Telegram id may use up to 52 bits: 16 digits). */
const BARE_ID_RE = /^\d{5,16}$/;

/**
 * The ids that should be credited for releasing this request, in order,
 * de-duplicated. Pure — no I/O — so it is cheap to test.
 *
 * @param {object} actionJSON the queue row's parsed ActionJSON
 * @param {string|number} actorId whoever completed the final step
 * @returns {string[]}
 */
function approverIds(actionJSON, actorId) {
  const aj = actionJSON || {};
  const out = [];
  const push = (v) => {
    const id = String(v == null ? '' : v).trim();
    if (id && !SYSTEM_ACTORS.has(id.toLowerCase()) && !out.includes(id)) out.push(id);
  };

  // Dual-admin: the first signature was parked here when the request stayed
  // pending. It must survive into the final stamp.
  if (Array.isArray(aj.approvals)) aj.approvals.forEach(push);

  const action = String(aj.action || '').trim();
  if (action === 'transfer_stock') {
    // The receiver flips the row; the admin who released it is on the record.
    push(aj.approvedBy);
    return out;
  }
  if (action === 'supply_request') {
    // The dispatch hand accepting the job flips the row; the approving admin
    // was stamped when the warehouse boy was assigned.
    push(aj.approvedByAdmin && aj.approvedByAdmin.user_id);
    return out;
  }

  push(actorId);
  return out;
}

/**
 * A human-readable label for the sheet's Approver cell and for cards —
 * names, not raw Telegram ids (LBL-1). Never throws: a naming failure must
 * not cost the approval, so an unresolvable id degrades to the id itself.
 *
 * @param {{actionJSON?:object, actorId?:string|number, bot?:object}} args
 * @returns {Promise<string>} e.g. "Emin" or "Emin + Boss"; '' when unknown
 */
/**
 * `actorAlways` (TRF-20 review, 22-Sep-2026): a transfer's approver ids are
 * the releasing admin only — the receiver flipping the row is not an
 * approver. A DECLINE or REJECT is different: the person who closed it IS
 * the record, and without this the Approver column stayed blank for every
 * declined transfer, button or script.
 */
async function labelFor({ actionJSON, actorId, bot, actorAlways = false, plain = false } = {}) {
  const ids = approverIds(actionJSON, actorId);
  if (actorAlways) for (const id of approverIds({}, actorId)) if (!ids.includes(id)) ids.push(id);
  if (!ids.length) return '';
  try {
    const names = [];
    for (const id of ids) names.push(await nameOf(id, bot, { plain }));
    return names.join(PAIR_JOIN);
  } catch (e) {
    logger?.warn?.(`approverStamp: name resolution failed (${e.message}); stamping ids`);
    return ids.join(PAIR_JOIN);
  }
}

/** The bot a caller passed, else the one bound at boot (adminNotice), else none. */
function botFor(bot) {
  if (bot && typeof bot.getChat === 'function') return bot;
  try {
    const bound = require('./adminNotice').boundBot();
    return bound && typeof bound.getChat === 'function' ? bound : (bot || null);
  } catch (_) {
    return bot || null;
  }
}

/**
 * APR-NAME — ONE approver as records and cards print them: the Users-sheet
 * name alone, else the name the person gave Telegram with the number beside
 * it ("Musa K (8794000000)"), else the number. The executor has no bot of
 * its own, so the bot bound at boot stands in: without it an admin who is
 * not on the Users sheet was stamped as a bare number (19-Dec-2026).
 * `opts.plain` is for a person who is NOT an approver (the requester of a
 * payment on the finance card): the name as every other card prints it,
 * with no number beside a Telegram name.
 * Never throws.
 * @param {string|number} id
 * @param {object} [bot]
 * @param {{plain?:boolean}} [opts]
 * @returns {Promise<string>}
 */
async function nameOf(id, bot, opts) {
  const key = String(id == null ? '' : id).trim();
  if (!key) return '';
  try {
    // Through the exported function on purpose: tests replace it.
    const form = opts && opts.plain ? undefined : { approver: true };
    const label = await require('./approvalCards').resolveUserLabel(key, botFor(bot), form);
    return label && label !== 'Unknown' ? String(label) : key;
  } catch (e) {
    logger?.warn?.(`approverStamp: name of ${key} could not be read (${e.message})`);
    return key;
  }
}

/**
 * APR-NAME — a STORED approver text as it should be shown now. A record
 * written while a name could not be read holds a bare number ("8794000000",
 * or one part of a pair: "Musa + 8794000000"); each such part is looked up
 * again. Everything else is returned exactly as stored, and the sheet is
 * never rewritten. Never throws.
 * @param {string} text the Approver cell (or approved_by)
 * @param {object} [bot]
 * @returns {Promise<string>}
 */
async function displayLabel(text, bot) {
  const raw = String(text == null ? '' : text);
  if (!/\d{5}/.test(raw)) return raw;
  try {
    const parts = raw.split(PAIR_SPLIT_RE);
    let changed = false;
    for (let i = 0; i < parts.length; i += 2) {
      const part = parts[i].trim();
      if (!BARE_ID_RE.test(part)) continue;
      const label = await nameOf(part, bot);
      if (label && label !== part) { parts[i] = label; changed = true; }
    }
    return changed ? parts.join('') : raw;
  } catch (e) {
    logger?.warn?.(`approverStamp: a stored approver could not be looked up again (${e.message})`);
    return raw;
  }
}

/**
 * APR-NAME — the signers of a request (approvalProgress.trailOf) with every
 * name that is missing, or is only the number, looked up again. The array is
 * changed in place and handed back; a stored name is kept as it is.
 * Never throws.
 * @param {Array<{id:string, name:string, at?:string}>} trail
 * @param {object} [bot]
 * @returns {Promise<Array>}
 */
async function refreshTrail(trail, bot) {
  if (!Array.isArray(trail)) return trail;
  for (const signer of trail) {
    if (!signer || typeof signer !== 'object') continue;
    const id = String(signer.id == null ? '' : signer.id).trim();
    if (!id) continue;
    const stored = String(signer.name == null ? '' : signer.name).trim();
    if (stored && stored !== id) continue;
    try {
      signer.name = await nameOf(id, bot);
    } catch (_) {
      signer.name = stored || id;
    }
  }
  return trail;
}

module.exports = {
  labelFor, approverIds, nameOf, displayLabel, refreshTrail,
  _internals: { SYSTEM_ACTORS, PAIR_JOIN, BARE_ID_RE, botFor },
};
