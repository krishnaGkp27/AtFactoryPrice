'use strict';

/**
 * userRoster — what 👥 Manage Users prints (ADM-1, owner 19-Dec-2026).
 *
 * The owner saw approvals stamped with a ten-digit number and asked who that
 * was. The answer was on no screen: who may approve in 🛂 Approvals is
 * decided by the Railway variable ADMIN_IDS, and an admin on that list who
 * has no row on the Users sheet appeared nowhere in the bot. This module
 * draws the admins of that list, by number and name, at the top of the
 * Manage Users screen, and says where a name comes from when it is not the
 * Users sheet:
 *
 *   👑 *Admins · 4*
 *   • Krishna (777) · you
 *   • Musa (888)
 *   ⚠️ No name on the Users sheet:
 *   • Musa K (8794000000) · name from Telegram
 *   • 9990001111 · no name found
 *   They approve in 🛂 Approvals. The list is the Railway variable `ADMIN_IDS`.
 *
 * and, when the Users sheet gives somebody the role admin who is NOT on that
 * list, says so and says what that person can and cannot do.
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

/**
 * How long one admin's name may take before the screen goes on without it.
 * Longer than the name lookup's own wait for Telegram (three seconds), so an
 * answer that Telegram gave in time is not thrown away here.
 */
const NAME_WAIT_MS = 4000;

/** What a Telegram id looks like (up to 52 bits: sixteen digits). */
const TELEGRAM_ID_RE = /^\d{1,16}$/;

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

const str = (v) => String(v == null ? '' : v).trim();

/** The Railway ADMIN_IDS ids, in the owner's order, each once. */
function adminIds() {
  const out = [];
  for (const raw of (config.access && config.access.adminIds) || []) {
    const id = str(raw);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

const sameId = (u, id) => str(u && u.user_id) === id;

/**
 * What the bot lets a person do who holds the admin role on the Users sheet
 * and is NOT in ADMIN_IDS. Only what was read in the code (the lines were
 * corrected after each of three independent reviews; a line is added or
 * changed only after the same check):
 *  - 🛂 Approvals, every Approve / Reject of a request and the admin tiles
 *    of 👥 Human Resources ask ADMIN_IDS, and approval cards are not sent to
 *    such a person. Their menu takes its tiles from their department, PLUS
 *    the task manager's tiles: `taskFlow.visibleTaskActivityCodes` asks the
 *    wider "is an admin" question, so nothing is said about the menu as a
 *    whole;
 *  - the two-admin gate counts such a requester as an admin, so a request
 *    of theirs that needs two admins takes one approval;
 *  - a transfer's dispatch approval and receipt confirmation ask the wider
 *    question, and so does `transferFlow.completeDispatch`: a dispatch such
 *    a person makes is not parked for an admin, it moves the stock;
 *  - a customer's balance and ledger (typed `Balance X` / `Ledger X`, the
 *    customer card), 👋 Pending Users and the promote / deactivate doors ask
 *    the wider question too. The last three are tiles: they are offered only
 *    where the person's department lists them.
 * Left out on purpose: the trial balance (reached only when the AI may read
 * typed text), ➕ Add Employee (its tile asks ADMIN_IDS), and "what an admin
 * enters without approval": the risk check lets an admin's own entry through
 * for two older typed actions only, and the doors where an admin writes
 * directly (⚡ Quick Add, 🗂 Manage Catalog Stock, ➕ Add Warehouse) ask
 * ADMIN_IDS.
 */
const SHEET_ADMIN_LINES = [
  'They cannot approve in 🛂 Approvals. Where the bot checks the admin role instead of that list, they pass. Among other things:',
  '• a request of theirs that needs two admins is approved by one admin',
  '• they get the task manager\'s tiles: Assign Task, Snap Task, Team Tasks, Pending Sign-off',
  '• they approve transfer dispatches and confirm receipts, and a transfer they dispatch themselves moves stock at once',
  '• they see customer balances and ledgers',
  '• where their department lists the tile, they open 👋 Pending Users and the promote and deactivate doors',
  'To end it, change the role on their Users row.',
];

/** A promise's answer, or `fallback` once `ms` have passed or it failed. Never rejects. */
function within(promise, ms, fallback) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([Promise.resolve(promise).catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

/**
 * Every admin of ADMIN_IDS with what is known about them.
 *
 * The name comes from the Users rows the screen has just read, when one of
 * them names the person: the block then agrees with the list under it. Only
 * a person those rows do not name is looked up (PendingUsers, then
 * Telegram), each lookup bounded by `waitMs`.
 *
 * `source`: 'users' the Users sheet · 'pending' / 'telegram' the name the
 * person gave Telegram · 'none' nobody knows a name · 'late' the lookup did
 * not answer in time · 'invalid' the entry is not a Telegram id at all.
 *
 * @param {{bot?:object, viewerId?:string|number, users?:Array<object>, waitMs?:number}} p
 * @returns {Promise<Array<{id:string, name:string, source:string, you:boolean, inactive:boolean}>>}
 */
async function admins({ bot, viewerId, users, waitMs = NAME_WAIT_MS } = {}) {
  const rows = Array.isArray(users) ? users : [];
  const viewer = str(viewerId);
  const isActiveRow = require('../middlewares/auth').isActiveRow;
  // async on purpose: a lookup that throws at once is a missing name too.
  const lookupUser = async (id) => require('./approvalCards').lookupUser(id, bot);
  return Promise.all(adminIds().map(async (id) => {
    const mine = rows.filter((u) => sameId(u, id));
    const base = {
      id,
      you: !!viewer && viewer === id,
      // On the sheet, but every row of theirs is switched off: still an admin.
      inactive: mine.length > 0 && !mine.some((u) => isActiveRow(u)),
    };
    if (!TELEGRAM_ID_RE.test(id)) return { ...base, name: '', source: 'invalid' };
    const named = mine.find((u) => isActiveRow(u) && str(u.name)) || mine.find((u) => str(u.name));
    if (named) return { ...base, name: str(named.name), source: 'users' };
    const who = await within(lookupUser(id), waitMs, { id, name: '', source: 'late' });
    const name = str(who && who.name);
    const source = (who && who.source) || 'none';
    return { ...base, name, source: name ? source : (source === 'late' ? 'late' : 'none') };
  }));
}

/** One admin as a line of the block. */
function adminLine(a) {
  const tail = [];
  if (a.source === 'invalid') tail.push('not a Telegram id: nobody can use it');
  else if (a.source === 'late') tail.push('name not read in time, open again');
  else if (!a.name) tail.push('no name found');
  else if (a.source !== 'users') tail.push('name from Telegram');
  if (a.inactive) tail.push('row switched off on the Users sheet, still an admin');
  if (a.you) tail.push('you');
  const head = a.name ? `${md(a.name)} (${md(a.id)})` : md(a.id);
  return `• ${head}${tail.length ? ` · ${tail.join(' · ')}` : ''}`;
}

/**
 * People the Users sheet gives the role admin who are NOT in ADMIN_IDS, by
 * the rule the bot itself uses (auth.isSheetAdminRow): each once, in sheet
 * order. Pure.
 * @returns {Array<{id:string, name:string}>}
 */
function sheetOnlyAdmins(list, users) {
  const isSheetAdminRow = require('../middlewares/auth').isSheetAdminRow;
  const ids = new Set((Array.isArray(list) ? list : []).map((a) => a.id));
  const seen = new Set();
  const out = [];
  for (const u of Array.isArray(users) ? users : []) {
    const id = str(u && u.user_id);
    if (!id || ids.has(id) || seen.has(id) || !isSheetAdminRow(u)) continue;
    seen.add(id);
    out.push({ id, name: str(u.name) });
  }
  return out;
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
    lines.push('⚠️ No name on the Users sheet:');
    for (const a of offSheet) lines.push(adminLine(a));
  }
  lines.push('They approve in 🛂 Approvals. The list is the Railway variable `ADMIN_IDS`.');
  // An active Users row with the role admin whose id is NOT in ADMIN_IDS.
  // Such a person cannot tap Approve in 🛂 Approvals, but the bot does treat
  // them as an admin elsewhere, and the owner must be able to see that.
  const sheetOnly = sheetOnlyAdmins(all, users);
  if (sheetOnly.length) {
    lines.push('');
    lines.push('⚠️ Admin role on the Users sheet, not in `ADMIN_IDS`:');
    // One person per line: a long screen is cut between lines only.
    for (const p of sheetOnly) lines.push(`• ${p.name ? `${md(p.name)} (${md(p.id)})` : md(p.id)}`);
    // Each line below was checked against the code that grants it (the
    // owner judges a mistyped role from this list): keep it to what holds.
    for (const line of SHEET_ADMIN_LINES) lines.push(line);
  }
  return lines;
}

/**
 * The block as text for the top of 👥 Manage Users, ending in a blank line.
 * Drawn in the admin's own private chat only: in any other chat one line
 * says where to open it (the block carries ids and Telegram names that are
 * on no sheet). Never throws: a block that cannot be built says so in one
 * line.
 * @param {{bot?:object, chatId?:string|number, viewerId?:string|number, users?:Array<object>, waitMs?:number}} p
 * @returns {Promise<string>}
 */
async function adminBlock(p = {}) {
  try {
    const chat = str(p.chatId);
    if (chat && chat !== str(p.viewerId)) {
      return '👑 *Admins*: open this screen in your private chat with the bot to see who they are.\n\n';
    }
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
  adminBlock, admins, adminLines, userLines, adminIds, sheetOnlyAdmins,
  _internals: { md, bold, adminLine, within, NAME_WAIT_MS, TELEGRAM_ID_RE, SHEET_ADMIN_LINES },
};
