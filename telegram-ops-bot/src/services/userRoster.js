'use strict';

/**
 * userRoster — what 👥 Manage Users prints (ADM-1, owner 19-Dec-2026).
 *
 * The owner saw approvals stamped with a ten-digit number and asked who that
 * was. The answer is on no screen: who may approve is decided by the Railway
 * variable ADMIN_IDS, and an admin on that list who has no row on the Users
 * sheet appears nowhere in the bot. This module draws the admins of that
 * list, by number and name, at the top of the Manage Users screen, and says
 * where each name comes from:
 *
 *   👑 *Admins · 4*
 *   • Krishna (777) · you
 *   • Musa (888)
 *   ⚠️ No name on the Users sheet (name from Telegram):
 *   • Musa K (8794000000)
 *   • 9990001111 · no name found
 *   Set in Railway: `ADMIN_IDS`
 *
 * It also holds the two lines of one Users-sheet person on that screen
 * (userLines), written so that no name, department or store can make
 * Telegram refuse the screen: before this a department called `Night_Shift`
 * or a person called `A*` did, and the admin was sent nothing.
 *
 * Read-only: nothing here changes who is an admin. Never throws.
 */

const config = require('../config');
const logger = require('../utils/logger');
const usersRepository = require('../repositories/usersRepository');

/** How long one admin's name may take before the screen goes on without it. */
const NAME_WAIT_MS = 3000;

/** Legacy-Markdown text OUTSIDE bold or italic: `_ * \` [` are escaped (not `]`: it would print its backslash). */
const md = (s) => String(s == null ? '' : s).replace(/([_*`[])/g, '\\$1');

/**
 * A name in bold. Inside bold nothing can be escaped, so a name that holds
 * the bold mark itself is printed plain and escaped instead.
 */
const bold = (s) => {
  const t = String(s == null ? '' : s);
  if (!t) return '';
  return t.includes('*') ? md(t) : `*${t}*`;
};

/** The Railway ADMIN_IDS ids, in the owner's order, each once. */
function adminIds() {
  const out = [];
  for (const raw of (config.access && config.access.adminIds) || []) {
    const id = String(raw == null ? '' : raw).trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

const sameId = (u, id) => String((u && u.user_id) == null ? '' : u.user_id).trim() === id;
const isAdminRole = (u) => String((u && u.role) || '').trim().toLowerCase() === 'admin';

/** A lookup that never throws and never takes longer than `ms`. */
function within(promise, ms, fallback) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([Promise.resolve(promise).catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

/**
 * Every admin of ADMIN_IDS with what is known about them.
 * @param {{bot?:object, viewerId?:string|number, users?:Array<object>, waitMs?:number}} p
 * @returns {Promise<Array<{id:string, name:string, source:'users'|'pending'|'telegram'|'none', you:boolean, inactive:boolean}>>}
 */
async function admins({ bot, viewerId, users, waitMs = NAME_WAIT_MS } = {}) {
  const rows = Array.isArray(users) ? users : [];
  const viewer = String(viewerId == null ? '' : viewerId).trim();
  // async on purpose: a lookup that throws at once is a missing name too.
  const lookupUser = async (id) => require('./approvalCards').lookupUser(id, bot);
  return Promise.all(adminIds().map(async (id) => {
    const mine = rows.filter((u) => sameId(u, id));
    const who = await within(lookupUser(id), waitMs, { id, name: '', source: 'none' });
    return {
      id,
      name: String((who && who.name) || ''),
      source: (who && who.source) || 'none',
      you: !!viewer && viewer === id,
      // On the sheet, but every row of theirs is switched off: still an admin.
      inactive: mine.length > 0 && !mine.some((u) => usersRepository.isActive(u)),
    };
  }));
}

/** One admin as a line of the block. */
function adminLine(a) {
  const tail = [];
  if (!a.name) tail.push('no name found');
  if (a.inactive) tail.push('row inactive');
  if (a.you) tail.push('you');
  const head = a.name ? `${md(a.name)} (${md(a.id)})` : md(a.id);
  return `• ${head}${tail.length ? ` · ${tail.join(' · ')}` : ''}`;
}

/**
 * The block's lines. Pure.
 * @param {Array<object>} list from admins()
 * @param {Array<object>} [users] the Users rows, for people who are admin on the sheet only
 * @returns {string[]}
 */
function adminLines(list, users) {
  const all = Array.isArray(list) ? list : [];
  const onSheet = all.filter((a) => a.source === 'users');
  const offSheet = all.filter((a) => a.source !== 'users');
  const lines = [`👑 *Admins · ${all.length}*`];
  if (!all.length) lines.push('Nobody is listed.');
  for (const a of onSheet) lines.push(adminLine(a));
  if (offSheet.length) {
    lines.push('⚠️ No name on the Users sheet (name from Telegram):');
    for (const a of offSheet) lines.push(adminLine(a));
  }
  // An active Users row with role admin whose id is NOT in ADMIN_IDS: the
  // bot lets such a person into some admin screens, but never to approve.
  const ids = new Set(all.map((a) => a.id));
  const seen = new Set();
  const sheetOnly = [];
  for (const u of Array.isArray(users) ? users : []) {
    const id = String((u && u.user_id) == null ? '' : u.user_id).trim();
    if (!id || ids.has(id) || seen.has(id) || !isAdminRole(u) || !usersRepository.isActive(u)) continue;
    seen.add(id);
    sheetOnly.push(`${md(u.name || id)} (${md(id)})`);
  }
  if (sheetOnly.length) lines.push(`Admin on the sheet only, cannot approve: ${sheetOnly.join(', ')}`);
  lines.push('Set in Railway: `ADMIN_IDS`');
  return lines;
}

/**
 * The block as text for the top of 👥 Manage Users, ending in a blank line.
 * Never throws: a block that cannot be built says so in one line.
 * @param {{bot?:object, viewerId?:string|number, users?:Array<object>, waitMs?:number}} p
 * @returns {Promise<string>}
 */
async function adminBlock(p = {}) {
  try {
    return `${adminLines(await admins(p), p.users).join('\n')}\n\n`;
  } catch (e) {
    logger.warn(`userRoster: the admins could not be listed: ${e.message}`);
    return '👑 *Admins* could not be read right now.\n\n';
  }
}

/**
 * The two lines of one Users-sheet person on 👥 Manage Users, as before:
 * `• *Name* (id)` / `  Depts: … | Warehouses: …`, now safe whatever the
 * name, department or store holds.
 * @param {object} u a Users row
 * @returns {string} ends with a line break
 */
function userLines(u) {
  const row = u || {};
  const depts = (Array.isArray(row.departments) && row.departments.length)
    ? row.departments.join(', ')
    : (row.department || '-');
  const wh = (Array.isArray(row.warehouses) && row.warehouses.length) ? row.warehouses.join(', ') : '-';
  return `• ${bold(row.name || row.user_id)} (${md(row.user_id)})\n  Depts: ${md(depts)} | Warehouses: ${md(wh)}\n`;
}

module.exports = {
  adminBlock, admins, adminLines, userLines, adminIds,
  _internals: { md, bold, adminLine, within, NAME_WAIT_MS },
};

