'use strict';

/**
 * WH-R1 (owner, 20-Dec-2026) — every word of Remove / Restore a warehouse.
 * Pure: no I/O, no clock. All texts are PLAIN (no parse mode): a warehouse
 * name may hold `_ * [ \``. The door (flows/warehouseRemoveFlow), the
 * approval card (approvalCards) and the executor (warehouseRemoval) all
 * draw from here, so one screen never reads two ways.
 */

const REASONS = Object.freeze({
  m: Object.freeze({ code: 'mistake', label: 'Added by mistake' }),
  c: Object.freeze({ code: 'closed', label: 'Closed' }),
  d: Object.freeze({ code: 'duplicate', label: 'Duplicate name' }),
});

const CHIP_MAX = 60;
const MAX_SPELLINGS = 4;
const PICK_TITLE = '➖ Remove a warehouse';
const RESTORE_TITLE = '↩️ Restore a removed warehouse';
const NOTHING_DELETED = 'Nothing is deleted. Goods, sales and reports stay as they are.';
const COMES_BACK = 'It comes back where goods arrive and where a store is assigned.';
const NOTHING_ELSE = 'Nothing else changes: its goods, sales and records were never touched.';
const SOLE_ADMIN = '🔒 A second admin must approve this, and you are the only admin. Nothing can be sent.';

const reg = () => require('./warehouseRegistry');
const counts = (c) => require('./unitDisplayService').formatCounts({ ...(c || {}), empty: '' });
const plural = (n, one, many) => (n === 1 ? one : many);
const str = (v) => String(v == null ? '' : v);

// ── the pick list ───────────────────────────────────────────────────────

/**
 * One group per store key: the names on Inventory rows, in WAREHOUSE_LIST
 * and in the Locations register. name = the spelling on most rows, then A–Z.
 * Sorted: nothing live first (A–Z), then the rest (A–Z). The caller drops
 * the removed keys.
 */
function groupPlaces({ rows, settings, locationNames } = {}) {
  const R = reg();
  const held = require('./warehouseRemoval').holdingsByStore(rows || []);
  const out = new Map();
  for (const [k, h] of held) out.set(k, { key: k, name: h.name, spellings: [...h.spellings], shelf: h.shelf, road: h.road, live: h.live });
  const listed = str(settings && settings.WAREHOUSE_LIST).split(',');
  for (const n of [...listed, ...(locationNames || [])]) {
    const k = R.key(n);
    if (!k) continue;
    const t = R.tidy(n);
    if (!out.has(k)) out.set(k, { key: k, name: t, spellings: [t], shelf: { bales: 0, thans: 0 }, road: { bales: 0, thans: 0 }, live: 0 });
    else if (!out.get(k).spellings.includes(t)) out.get(k).spellings.push(t);
  }
  const az = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name, 'en');
  const list = [...out.values()];
  return [...list.filter((g) => !g.live).sort(az), ...list.filter((g) => g.live).sort(az)];
}

/** `Chinos · empty` · `Cashmere Store · 730B` · `Lagos · 3B on the road` · `Kano · in use`; at most 60 characters, the name shortened, never the count. */
function chipLabel(g) {
  const shelf = counts(g.shelf);
  const road = counts(g.road);
  let tail;
  if (shelf) tail = ` · ${shelf}`;
  else if (road) tail = ` · ${road} on the road`;
  else if (g.live > 0) tail = ' · in use';
  else tail = ' · empty';
  const name = Array.from(str(g.name));
  const room = CHIP_MAX - Array.from(tail).length;
  const shown = name.length > room ? `${name.slice(0, Math.max(1, room - 1)).join('')}…` : name.join('');
  return `${shown}${tail}`;
}

function pageLine(pg) { return pg && pg.pages > 1 ? `\npage ${pg.page + 1} of ${pg.pages}` : ''; }

function pickText({ pg, empty } = {}) {
  if (empty) return `${PICK_TITLE}\nNo warehouse to remove.`;
  return `${PICK_TITLE}\n${NOTHING_DELETED}${pageLine(pg)}`;
}

function restoreText({ pg, empty } = {}) {
  if (empty) return `${RESTORE_TITLE}\nNo warehouse is removed.`;
  return `${RESTORE_TITLE}\n${COMES_BACK}${pageLine(pg)}`;
}

// ── refused / check ─────────────────────────────────────────────────────

const GOODS = new Set(['shelf', 'road', 'unusual', 'blank']);

/**
 * What to do first, from the blockers' codes. `work` = there are open
 * transfers or waiting requests to finish (counted from the codes when not given).
 */
function closingSentence(codes, { work } = {}) {
  const set = new Set(codes || []);
  const acts = [];
  if ([...set].some((c) => GOODS.has(c))) acts.push('Move the goods out with 🚚 Transfer Stock');
  if (set.has('books')) acts.push('move the catalogue books with 🗂 Manage Catalog Stock');
  if (set.has('only_store')) acts.push('give them another store in 👥 Manage Users');
  // WH-R1 — the `name` blocker's own line already says "Rename it on the sheet first."
  const busy = work !== undefined ? !!work : (set.has('transfer') || set.has('requests'));
  if (!acts.length) return (!busy && [...set].every((c) => c === 'name') && set.size) ? '' : 'Finish these first.';
  const s = acts.join(', ') + (busy ? ' and finish these first.' : ' first.');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function refusedText(name, verdict) {
  const v = verdict || {};
  const blockers = v.blockers || [];
  const codes = blockers.map((b) => b.code);
  const f = v.facts || {};
  const roadWork = codes.includes('road') && (f.transfers || []).some((t) => t && t.toHere && t.onRoad);
  const work = codes.includes('transfer') || codes.includes('requests') || roadWork;
  return [`➖ Remove ${str(name)}: not possible yet`, ...blockers.map((b) => b.line), closingSentence(codes, { work })].filter(Boolean).join('\n');
}

/** The lines told but never blocking (after the ✅ lines). */
function disclosureLines(facts, spellings) {
  const f = facts || {};
  const out = [];
  const parts = [];
  const emp = Number(f.employees) || 0;
  const cus = Number(f.customers) || 0;
  if (emp) parts.push(`${emp} ${plural(emp, 'employee', 'employees')}`);
  if (cus) parts.push(`${cus} ${plural(cus, 'customer', 'customers')}`);
  if (parts.length) out.push(`👥 Still pointing at it: ${parts.join(', ')} (their records are not changed)`);
  const lp = Number(f.linkedPinned) || 0;
  if (lp) out.push(lp === 1 ? '🔗 1 linked person is pinned to it (their record is not changed)' : `🔗 ${lp} linked people are pinned to it (their records are not changed)`);
  const out2 = Number(f.booksOut) || 0;
  if (out2) {
    out.push(out2 === 1
      ? '📚 1 catalogue book given from there is still out; it can be returned to another place'
      : `📚 ${out2} catalogue books given from there are still out; they can be returned to another place`);
  }
  const dep = Number(f.departments) || 0;
  const br = Array.isArray(f.branchKeys) ? f.branchKeys.length : (Number(f.branchKeys) || 0);
  const also = [];
  if (dep) also.push(`${dep} ${plural(dep, 'department', 'departments')}`);
  if (br) also.push(`${br} ${plural(br, 'branch setting', 'branch settings')}`);
  if (also.length) out.push(`⚙️ Also listed by: ${also.join(', ')} (not changed)`);
  const sp = (spellings || []).filter(Boolean).slice(0, MAX_SPELLINGS);
  if (sp.length) out.push(`✏️ Also written as: ${sp.join(' · ')}`);
  return out;
}

function checkedLines(facts) {
  const out = Number((facts || {}).booksOut) || 0;
  return [
    '✅ No goods on the shelf or on the road',
    '✅ No waiting request names it',
    out ? '✅ No catalogue books in the office' : '✅ No catalogue books',
    '📒 Past sales from it stay in every report',
  ];
}

/** The check card (Why?), the send card (Reason: …), or the sole admin's card. */
function checkText(name, verdict, { reasonLabel, soleAdmin, sendError } = {}) {
  const v = verdict || {};
  const lines = [`➖ Remove ${str(name)}?`, ...checkedLines(v.facts), ...disclosureLines(v.facts, v.spellings), ''];
  if (soleAdmin) lines.push(SOLE_ADMIN);
  else if (reasonLabel) {
    if (sendError) lines.push(`⚠️ Could not send: ${str(sendError)}. Nothing was sent. Tap ✅ Send for approval again.`);
    lines.push(`Reason: ${reasonLabel}`);
  } else lines.push('Why?');
  return lines.join('\n');
}

function restoreCheckText(name, { soleAdmin } = {}) {
  const lines = [`↩️ Restore ${str(name)}?`, COMES_BACK, NOTHING_ELSE];
  if (soleAdmin) lines.push(SOLE_ADMIN);
  return lines.join('\n');
}

// ── after Send ──────────────────────────────────────────────────────────

function receiptText({ mode, name, reasonLabel, ref, duplicate, reached } = {}) {
  const what = mode === 'restore' ? `↩️ Restore ${str(name)}` : `➖ Remove ${str(name)}${reasonLabel ? ` · ${reasonLabel}` : ''}`;
  const lines = [
    `⏳ ${duplicate ? 'Already sent' : 'Sent'} for approval · ${str(ref)}`,
    what,
    'One other admin approves. Nothing changes until then, and the checks run again at approval.',
  ];
  if (reached === 0) lines.push('⚠️ The card reached no other admin. They can approve it in 🛂 Approvals → 🏭 Warehouse & labels.');
  return lines.join('\n');
}

/** A Send that finds its own request already decided (an earlier Send of it landed, its answer was lost). */
function decidedText({ mode, name, reasonLabel, ref, status } = {}) {
  const what = mode === 'restore' ? `↩️ Restore ${str(name)}` : `➖ Remove ${str(name)}${reasonLabel ? ` · ${reasonLabel}` : ''}`;
  return [`ℹ️ ${str(ref)} was already sent and is ${str(status) || 'decided'}.`, what, 'Nothing new was sent.'].join('\n');
}

function waitingText({ name, open, askerName, age, ref } = {}) {
  const o = open || {};
  const r = ref || require('./approvalCards').shortRequestRef(o.requestId);
  const kind = o.action === 'restore_warehouse' ? '↩️ Restore' : '➖ Remove';
  const who = [kind, askerName ? `asked by ${askerName}` : '', age || ''].filter(Boolean).join(' · ');
  return [`⏳ A request for ${str(name)} is already waiting · ${r}`, who, 'One request at a time for one warehouse.'].join('\n');
}

function goneText({ mode, name, missing } = {}) {
  if (missing) return `ℹ️ ${str(name)} is not in the list any more.`;
  if (mode === 'restore') return `↩️ Restore ${str(name)}\nℹ️ ${str(name)} is not removed any more. Nothing to do.`;
  return `➖ Remove ${str(name)}\nℹ️ ${str(name)} is already removed. Nothing to do.`;
}

/** `Inventory sheet` · `Inventory and Users sheets` · `Inventory, Users and Customers sheets`. */
function listSheets(failed) {
  const f = (failed || []).filter(Boolean);
  if (!f.length) return 'records';
  if (f.length === 1) return `${f[0]} sheet`;
  return `${f.slice(0, -1).join(', ')} and ${f[f.length - 1]} sheets`;
}

function unreadableLine(failed) { return `⚠️ Could not read the ${listSheets(failed)} just now. Nothing was changed.`; }

function failedText({ mode, failed } = {}) {
  return [mode === 'restore' ? RESTORE_TITLE : PICK_TITLE, unreadableLine(failed), 'Tap 🔄 Try again in a minute.'].join('\n');
}

// ── the approval card, the closing note, the notice ─────────────────────

/** What the other admin reads (🛂 Approvals, the DM, the reminder). */
function adminCard(aj, { decided } = {}) {
  const a = aj || {};
  const name = str(a.name).trim();
  if (a.action === 'restore_warehouse') return [`↩️ Restore warehouse — ${name}`, COMES_BACK, NOTHING_ELSE].join('\n');
  const lines = [`➖ Remove warehouse — ${name}`];
  if (a.reason) lines.push(`Reason: ${a.reason}`);
  if (a.facts && typeof a.facts === 'object') {
    lines.push('Checked when it was asked:', ...checkedLines(a.facts), ...disclosureLines(a.facts, a.facts.spellings));
  }
  lines.push('Nothing is deleted: goods, sales and reports stay as they are.');
  if (!decided) lines.push('The checks run again when you approve: if anything has changed, nothing is removed.');
  return lines.join('\n');
}

/** The executor's result.note: the approving admin's reply and the requester's closing card. */
function closingNote(aj) {
  const a = aj || {};
  const name = str(a.name).trim();
  if (a.action === 'restore_warehouse') return `🏭 ${name} is restored. It is offered again where goods arrive and where a store is assigned.`;
  return `🏭 ${name} is removed. It is hidden where goods arrive or a store is assigned; its goods, sales and records stay as they were. ↩️ Restore brings it back.`;
}

/** One message to the other admins once the request is closed. */
function noticeText(aj, { ref, askerName, approverName } = {}) {
  const a = aj || {};
  const name = str(a.name).trim();
  const who = `Asked by ${str(askerName)} · approved by ${str(approverName)}`;
  if (a.action === 'restore_warehouse') return [`↩️ Warehouse ${name} restored · ${str(ref)}`, who].join('\n');
  const lines = [`➖ Warehouse ${name} removed · ${str(ref)}`];
  if (a.reason) lines.push(`Reason: ${a.reason}`);
  lines.push(who, 'Nothing was deleted. ↩️ Restore in 🏭 Warehouses brings it back.');
  return lines.join('\n');
}

module.exports = {
  REASONS, SOLE_ADMIN,
  groupPlaces, chipLabel, pickText, restoreText, refusedText, closingSentence,
  checkText, restoreCheckText, receiptText, decidedText, waitingText, goneText, failedText,
  unreadableLine, listSheets, adminCard, closingNote, noticeText, disclosureLines,
};
