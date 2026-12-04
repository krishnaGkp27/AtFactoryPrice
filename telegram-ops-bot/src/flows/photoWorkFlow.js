'use strict';

/**
 * src/flows/photoWorkFlow.js — PWK-1 📷 PHOTO WORK screens (owner's go, 04-Dec-2026).
 *
 * "A reminder needs to be sent with the design number that doesn't have the
 * image associated, for the admin. The admin will allocate this work to the
 * member of Telegram employed under it … and they will get a reminder as set."
 *
 * The rules, the cards and the scheduler live in services/photoWork*.js; this
 * module draws the screens (spec PWK-1 §3–§6):
 *
 *   tile (admin)     the admins' card + one line per assignment, with
 *                    🔔 Remind now · ⏹ Stop each, 👤 Assign · 📋 Show all
 *   tile (employee)  their own card, or "No photo work is assigned to you."
 *   Assign           who → which (All / Pick) → how often → the card goes
 *                    out at once, the admin is back on the tile with one line
 *   chip             opens 📷 Upload Product Photo already set to the design
 *
 * Every card is PLAIN text (no parse_mode): names and designs need no escaping.
 *
 * Callback namespace `pwk:` (all under 64 bytes):
 *   home                 the tile, session-free
 *   list:<page>          📋 Show all, session-free (admins)
 *   now:<id>             🔔 Remind now, session-free (admins)
 *   stop:<id>            ⏹ Stop — asks once; stopx:<id> = yes (admins)
 *   u:<assignment>:<i>   the employee's design chip, session-free (the assignee only)
 *   as                   open Assign (admins; starts the session)
 *   w:<i> · wp:<page>    who (index into session.people) · a page of people
 *   all · pick           which: every design nobody holds / tick them
 *   t:<i> · tp:<page>    tick a design · a page of designs
 *   go                   the ticked designs → how often
 *   c:<minutes>          how often (0, 360, 720, 1440, 2880) → assign
 *   noop                 nothing
 */

const sessionStore = require('../utils/sessionStore');
const { makeRenderer, chunk } = require('../utils/flowKit');
const { editOrSend } = require('../utils/telegramUI');
const auth = require('../middlewares/auth');
const usersRepository = require('../repositories/usersRepository');
const departmentsRepo = require('../repositories/departmentsRepository');
const repo = require('../repositories/photoWorkRepository');
const activityRegistry = require('../services/activityRegistry');
const fieldRoles = require('../services/fieldRoles');
const photoWork = require('../services/photoWork');
const cards = require('../services/photoWorkCards');
const reminder = require('../services/photoWorkReminder');
const logger = require('../utils/logger');

const SESSION_TYPE = 'photo_work_flow';
const NS = 'pwk';
const UPLOAD_CODE = 'upload_design_photo';
const PEOPLE_PAGE = 8;
const PICK_PAGE = 12;
const NAME_ON_BUTTON = 24;

/** How often (spec §4): minutes → button. */
const INTERVALS = [
  [0, '🔔 Once'],
  [360, '🔁 Every 6 hours'],
  [720, '🔁 Every 12 hours'],
  [1440, '🔁 Daily'],
  [2880, '🔁 Every 2 days'],
];

const LOCK_SELF = '🔒 You cannot upload photos yet. Ask an admin to add upload_design_photo to your department.';
const lockWarning = (name) => `⚠️ ${name} cannot open 📷 Upload Product Photo yet — add upload_design_photo to their department.`;
const READ_FAILED = '⚠️ Could not read the stock sheet — try again in a minute.';

const render = makeRenderer({ parseMode: null });

const kb = (rows) => ({ inline_keyboard: rows });
const homeRow = () => [{ text: '⬅ Photo Work', callback_data: `${NS}:home` }];
const short = (s, n) => {
  const t = String(s == null ? '' : s).trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const pagesOf = (n, per) => Math.max(1, Math.ceil(n / per));
const clampPage = (p, pages) => Math.min(Math.max(0, Math.floor(Number(p) || 0)), pages - 1);

/* ── who may do what ───────────────────────────────────────────────── */

const isAdmin = (userId) => auth.isAdmin(String(userId));

/** A marketer, salesman or customer: never given photo work (spec §4). */
function isFieldOrCustomer(user) {
  const role = String((user && user.role) || '').trim().toLowerCase();
  return fieldRoles.isFieldRole(role) || role === 'customer';
}

/** The activity codes a person's departments open — the menu's own reading (filterByCodes). */
async function departmentCodes(user) {
  const names = (user && Array.isArray(user.departments) && user.departments.length)
    ? user.departments
    : (user && user.department ? [user.department] : []);
  const codes = new Set();
  for (const name of names) {
    const dept = await Promise.resolve().then(() => departmentsRepo.findByName(name)).catch(() => null);
    if (!dept) continue;
    for (const a of activityRegistry.filterByCodes(dept.allowed_activities)) codes.add(a.code);
  }
  return codes;
}

/** May this person open 📷 Upload Product Photo? Admins always; otherwise their department lists it. */
async function canUpload(userId, user) {
  if (isAdmin(userId)) return true;
  if (!user || !usersRepository.isActive(user) || isFieldOrCustomer(user)) return false;
  return (await departmentCodes(user)).has(UPLOAD_CODE);
}

/** Active employees who may be given photo work: no admins, no field roles (spec §4). */
async function loadPeople() {
  const all = await usersRepository.getAll();
  const seen = new Set();
  const people = [];
  for (const u of all || []) {
    const id = String((u && u.user_id) || '').trim();
    if (!id || seen.has(id) || !usersRepository.isActive(u)) continue;
    if (isAdmin(id) || String(u.role || '').trim().toLowerCase() === 'admin') continue;
    if (isFieldOrCustomer(u)) continue;
    seen.add(id);
    people.push({ id, name: String(u.name || id).trim(), locked: !(await canUpload(id, u)) });
  }
  return people.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

/* ── cards ─────────────────────────────────────────────────────────── */

const readFailedCard = () => ({
  text: READ_FAILED,
  keyboard: kb([[{ text: '🔁 Try again', callback_data: `${NS}:home` }]]),
});

/** Draw a card in place of `messageId` (else a new message), with optional lines above it. */
async function show(bot, chatId, messageId, card, top) {
  const text = top ? `${top}\n\n${card.text}` : card.text;
  return editOrSend(bot, chatId, messageId, text, { reply_markup: card.keyboard });
}

/**
 * The employee's own card (spec §5). Nothing left and nothing waiting = the
 * work is finished here and then (spec §6) and the done card is shown.
 */
async function employeeCardFor(bot, userId, { missing } = {}) {
  const a = await repo.getActiveFor(String(userId));
  if (!a) return cards.noWorkCard();
  let m = missing;
  if (!m) {
    try { m = await photoWork.missing(); } catch (e) {
      logger.warn(`photoWorkFlow: could not read the sheets: ${e.message}`);
      return readFailedCard();
    }
  }
  const { left, waiting } = photoWork.leftOf(a, m);
  if (!left.length && !waiting.length) {
    try { await reminder.finish(bot, a); } catch (e) { logger.warn(`photoWorkFlow: finish ${a.id}: ${e.message}`); }
    return cards.doneCard();
  }
  const names = await photoWork.namesFor([a.assignedBy]);
  return cards.employeeCard(a, left, waiting, names);
}

/** The tile (spec §3): the admins' card with the assignments, or the employee's own card. */
async function homeCard(bot, userId) {
  if (!isAdmin(userId)) return employeeCardFor(bot, userId);
  let m;
  try { m = await photoWork.missing(); } catch (e) {
    logger.warn(`photoWorkFlow: could not read the sheets: ${e.message}`);
    return readFailedCard();
  }
  const names = await photoWork.namesFor((m.assignments || []).map((a) => a.assigneeId));
  return cards.adminCard(m, m.assignments || [], names, { forTile: true, now: new Date() });
}

async function showHome(bot, chatId, messageId, userId, top) {
  await show(bot, chatId, messageId, await homeCard(bot, userId), top);
}

function endSession(userId, outcome = 'completed') {
  const s = sessionStore.get(userId);
  if (s && s.type === SESSION_TYPE) sessionStore.clear(userId, outcome);
}

/* ── entry ─────────────────────────────────────────────────────────── */

async function start(bot, chatId, userId, messageId) {
  endSession(String(userId), 'cancelled');
  await showHome(bot, chatId, messageId, String(userId));
}

/* ── Assign: who ───────────────────────────────────────────────────── */

async function renderWho(bot, chatId, userId) {
  const s = sessionStore.get(userId);
  if (!s) return;
  const pages = pagesOf(s.people.length, PEOPLE_PAGE);
  s.page = clampPage(s.page, pages);
  sessionStore.set(userId, s);
  const lines = ['📷 Photo Work · Assign', 'Who takes the photos?'];
  if (pages > 1) lines.push(`page ${s.page + 1} of ${pages}`);
  if (!s.people.length) lines.push('No active employee to give it to.');
  if (s.people.some((p) => p.locked)) lines.push('🔒 = cannot open Upload Product Photo yet');
  const from = s.page * PEOPLE_PAGE;
  const chips = s.people.slice(from, from + PEOPLE_PAGE).map((p, j) => ({
    text: `${p.locked ? '🔒' : '👤'} ${short(p.name, NAME_ON_BUTTON)}`,
    callback_data: `${NS}:w:${from + j}`,
  }));
  const rows = chunk(chips, 2);
  const nav = [];
  if (s.page > 0) nav.push({ text: '◀ Back', callback_data: `${NS}:wp:${s.page - 1}` });
  if (s.page < pages - 1) nav.push({ text: 'Next ▶', callback_data: `${NS}:wp:${s.page + 1}` });
  if (nav.length) rows.push(nav);
  rows.push(homeRow());
  await render(bot, chatId, userId, lines.join('\n'), rows);
}

/* ── Assign: which ─────────────────────────────────────────────────── */

async function renderWhich(bot, chatId, userId) {
  const s = sessionStore.get(userId);
  if (!s || !s.target) return;
  const lines = [`📷 Assign to ${s.target.name}`];
  if (s.target.locked) lines.push(lockWarning(s.target.name));
  const rows = [];
  if (s.pickable.length) {
    lines.push('Which designs?');
    rows.push([{ text: `✅ All ${s.pickable.length} not assigned`, callback_data: `${NS}:all` }]);
    rows.push([{ text: '☑ Pick designs', callback_data: `${NS}:pick` }]);
  } else {
    lines.push('Every design without a photo is already given to someone or waiting for approval.');
  }
  rows.push([{ text: '⬅ Back', callback_data: `${NS}:wp:${s.page || 0}` }]);
  await render(bot, chatId, userId, lines.join('\n'), rows);
}

async function renderPick(bot, chatId, userId) {
  const s = sessionStore.get(userId);
  if (!s || !s.target) return;
  const pages = pagesOf(s.pickable.length, PICK_PAGE);
  s.tpage = clampPage(s.tpage, pages);
  sessionStore.set(userId, s);
  const lines = [`📷 Assign to ${s.target.name}`];
  if (s.target.locked) lines.push(lockWarning(s.target.name));
  lines.push('Tick the designs, then Continue.');
  if (pages > 1) lines.push(`page ${s.tpage + 1} of ${pages}`);
  const ticked = new Set(s.ticked);
  const from = s.tpage * PICK_PAGE;
  const chips = s.pickable.slice(from, from + PICK_PAGE).map((d, j) => ({
    text: `${ticked.has(from + j) ? '☑' : '☐'} ${d}`,
    callback_data: `${NS}:t:${from + j}`,
  }));
  const rows = chunk(chips, 2);
  const nav = [];
  if (s.tpage > 0) nav.push({ text: '◀ Back', callback_data: `${NS}:tp:${s.tpage - 1}` });
  if (s.tpage < pages - 1) nav.push({ text: 'Next ▶', callback_data: `${NS}:tp:${s.tpage + 1}` });
  if (nav.length) rows.push(nav);
  if (s.ticked.length) rows.push([{ text: `✅ Continue (${s.ticked.length})`, callback_data: `${NS}:go` }]);
  rows.push([{ text: '⬅ Back', callback_data: `${NS}:w:${s.target.index}` }]);
  await render(bot, chatId, userId, lines.join('\n'), rows);
}

/* ── Assign: how often ─────────────────────────────────────────────── */

async function renderOften(bot, chatId, userId) {
  const s = sessionStore.get(userId);
  if (!s || !s.target) return;
  const n = s.chosen.length;
  const lines = [`📷 Assign to ${s.target.name} · ${n} ${n === 1 ? 'design' : 'designs'}`];
  if (s.target.locked) lines.push(lockWarning(s.target.name));
  lines.push('How often should the reminder come?');
  const rows = INTERVALS.map(([min, label]) => [{ text: label, callback_data: `${NS}:c:${min}` }]);
  rows.push([{ text: '⬅ Back', callback_data: `${NS}:w:${s.target.index}` }]);
  await render(bot, chatId, userId, lines.join('\n'), rows);
}

/** Redraw whichever Assign screen the session is on. */
async function renderStep(bot, chatId, userId) {
  const s = sessionStore.get(userId);
  if (!s) return;
  if (s.step === 'which') return renderWhich(bot, chatId, userId);
  if (s.step === 'pick') return renderPick(bot, chatId, userId);
  if (s.step === 'often') return renderOften(bot, chatId, userId);
  return renderWho(bot, chatId, userId);
}

/** Who → which: the designs nobody holds and nobody's upload waits on. */
async function chooseTarget(bot, chatId, userId, s, index) {
  const p = s.people[index];
  if (!p) { s.step = 'who'; sessionStore.set(userId, s); return renderWho(bot, chatId, userId); }
  let m;
  try { m = await photoWork.missing(); } catch (e) {
    logger.warn(`photoWorkFlow: could not read the sheets: ${e.message}`);
    await render(bot, chatId, userId, READ_FAILED, [[{ text: '🔁 Try again', callback_data: `${NS}:w:${index}` }], homeRow()]);
    return undefined;
  }
  s.target = { ...p, index };
  s.pickable = m.designs.filter((d) => !d.pending && !d.holderId).map((d) => d.design);
  s.ticked = [];
  s.tpage = 0;
  s.chosen = [];
  s.step = 'which';
  sessionStore.set(userId, s);
  return renderWhich(bot, chatId, userId);
}

/** How often → assign, send the card at once, back on the tile with the result (spec §4). */
async function doAssign(bot, chatId, messageId, userId, s, minutes) {
  let r;
  try {
    r = await photoWork.assign({ assigneeId: s.target.id, assignedBy: userId, designs: s.chosen, intervalMin: minutes });
  } catch (e) {
    logger.warn(`photoWorkFlow: assign failed: ${e.message}`);
    await render(bot, chatId, userId, `${READ_FAILED}\nNothing was given.`,
      [[{ text: '🔁 Try again', callback_data: `${NS}:c:${minutes}` }], homeRow()]);
    return;
  }
  endSession(userId);
  const lines = [];
  if (r.added.length) lines.push(cards.assignedLine(r.added.length, s.target.name, minutes));
  else lines.push(`⚠️ Nothing new was given to ${s.target.name} — those designs are taken, waiting or done.`);
  if (r.added.length && r.refused.length) {
    lines.push(`${r.refused.length} not given — taken by someone else, waiting for approval or done.`);
  }
  if (r.assignment) {
    try { await reminder.sendCard(bot, r.assignment); } catch (e) {
      logger.warn(`photoWorkFlow: card to ${s.target.id} failed: ${e.message}`);
      lines.push('⚠️ The card could not be sent now — it goes out with the next reminder.');
    }
  }
  await showHome(bot, chatId, messageId, userId, lines.join('\n'));
}

/* ── the employee's chip ───────────────────────────────────────────── */

async function handleChip(bot, answer, chatId, messageId, userId, rest) {
  const [aid, idx] = rest.split(':').map((x) => parseInt(x, 10));
  const row = Number.isFinite(aid) ? await repo.getById(aid) : null;
  if (!row || row.assigneeId !== userId) { await answer('This card is not yours.', true); return; }
  if (row.status !== 'active') {
    await answer('This photo work has ended.');
    const card = row.status === 'stopped' ? cards.stoppedCard(await photoWork.nameOf(row.endedBy)) : cards.doneCard();
    await show(bot, chatId, messageId, card);
    return;
  }
  const design = row.designs[idx];
  let m;
  try { m = await photoWork.missing(); } catch (e) {
    logger.warn(`photoWorkFlow: could not read the sheets: ${e.message}`);
    await answer(READ_FAILED, true);
    return;
  }
  const entry = design == null ? null : m.byKey.get(photoWork.keyOf(design));
  if (!entry || entry.pending) {
    if (design == null) await answer();
    else await answer(entry ? `⏳ ${design} is waiting for approval.` : `✅ ${design} has its photo now.`);
    await show(bot, chatId, messageId, await employeeCardFor(bot, userId, { missing: m }));
    return;
  }
  const user = await usersRepository.findByUserId(userId);
  if (!(await canUpload(userId, user))) {
    await answer();
    await bot.sendMessage(chatId, LOCK_SELF);
    return;
  }
  await answer();
  await require('../controllers/telegramController').startDesignAssetUploadFlow(bot, chatId, userId, { design: entry.design });
}

/* ── admin actions on one assignment ───────────────────────────────── */

async function activeRow(id) {
  const row = Number.isFinite(id) ? await repo.getById(id) : null;
  return row && row.status === 'active' ? row : null;
}

async function remindNow(bot, answer, chatId, messageId, userId, id) {
  const row = await activeRow(id);
  if (!row) { await answer('That photo work has already ended.'); await showHome(bot, chatId, messageId, userId); return; }
  const name = await photoWork.nameOf(row.assigneeId);
  try {
    const r = await reminder.sendCard(bot, row);
    await answer(r.finished ? `${name} has finished — nothing left.` : `🔔 Card sent to ${name}.`);
  } catch (e) {
    logger.warn(`photoWorkFlow: remind ${id} failed: ${e.message}`);
    await answer('Could not read the stock sheet — nothing sent.', true);
  }
  await showHome(bot, chatId, messageId, userId);
}

async function askStop(bot, answer, chatId, messageId, userId, id) {
  const row = await activeRow(id);
  if (!row) { await answer('That photo work has already ended.'); await showHome(bot, chatId, messageId, userId); return; }
  await answer();
  const name = await photoWork.nameOf(row.assigneeId);
  await show(bot, chatId, messageId, {
    text: `⏹ Stop ${name}'s photo work?`,
    keyboard: kb([[
      { text: '✅ Yes, stop', callback_data: `${NS}:stopx:${row.id}` },
      { text: '✖ No', callback_data: `${NS}:home` },
    ]]),
  });
}

async function doStop(bot, answer, chatId, messageId, userId, id) {
  const row = await activeRow(id);
  const ended = row ? await photoWork.stop({ id: row.id, by: userId }) : null;
  if (!ended) { await answer('That photo work has already ended.'); await showHome(bot, chatId, messageId, userId); return; }
  await answer('Stopped.');
  const [byName, name] = [await photoWork.nameOf(userId), await photoWork.nameOf(row.assigneeId)];
  try { await reminder.redraw(bot, row, cards.stoppedCard(byName)); } catch (e) {
    logger.warn(`photoWorkFlow: stopped card ${row.id}: ${e.message}`);
  }
  await showHome(bot, chatId, messageId, userId, `⏹ ${name}'s photo work is stopped.`);
}

async function showList(bot, chatId, messageId, page) {
  let m;
  try { m = await photoWork.missing(); } catch (e) {
    logger.warn(`photoWorkFlow: could not read the sheets: ${e.message}`);
    await show(bot, chatId, messageId, readFailedCard());
    return;
  }
  const names = await photoWork.namesFor(m.designs.map((d) => d.holderId));
  await show(bot, chatId, messageId, cards.listPage(m, page, names));
}

/* ── the dispatcher ────────────────────────────────────────────────── */

async function handleCallback(bot, query) {
  const data = (query && query.data) || '';
  if (!data.startsWith(`${NS}:`)) return false;
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const messageId = query.message && query.message.message_id;
  const userId = String(query.from.id);
  const rest = data.slice(NS.length + 1);
  let answered = false;
  const answer = async (text, alert) => {
    if (answered) return;
    answered = true;
    try { await bot.answerCallbackQuery(query.id, text ? { text, show_alert: Boolean(alert) } : undefined); } catch (_) { /* stale */ }
  };

  try {
    if (rest === 'noop') { await answer(); return true; }
    if (rest === 'home') { await answer(); endSession(userId, 'cancelled'); await showHome(bot, chatId, messageId, userId); return true; }
    if (rest.startsWith('u:')) { await handleChip(bot, answer, chatId, messageId, userId, rest.slice(2)); return true; }

    // Everything below is an admin's.
    if (!isAdmin(userId)) {
      await answer('Admins only.', true);
      endSession(userId, 'cancelled');
      await showHome(bot, chatId, messageId, userId);
      return true;
    }

    if (rest.startsWith('list:')) { await answer(); await showList(bot, chatId, messageId, parseInt(rest.slice(5), 10)); return true; }
    if (rest.startsWith('now:')) { await remindNow(bot, answer, chatId, messageId, userId, parseInt(rest.slice(4), 10)); return true; }
    if (rest.startsWith('stop:')) { await askStop(bot, answer, chatId, messageId, userId, parseInt(rest.slice(5), 10)); return true; }
    if (rest.startsWith('stopx:')) { await doStop(bot, answer, chatId, messageId, userId, parseInt(rest.slice(6), 10)); return true; }

    if (rest === 'as') {
      await answer();
      const people = await loadPeople();
      sessionStore.set(userId, {
        type: SESSION_TYPE,
        step: 'who',
        flowMessageId: messageId || null,
        startedAt: new Date().toISOString(),
        people,
        page: 0,
        target: null,
        pickable: [],
        ticked: [],
        tpage: 0,
        chosen: [],
      });
      await renderWho(bot, chatId, userId);
      return true;
    }

    // The Assign steps need the live session.
    const s = sessionStore.get(userId);
    if (!s || s.type !== SESSION_TYPE) {
      await answer('That screen has expired.');
      await showHome(bot, chatId, messageId, userId);
      return true;
    }
    s.flowMessageId = messageId || s.flowMessageId;
    sessionStore.set(userId, s);
    await answer();

    if (rest.startsWith('wp:')) {
      s.step = 'who';
      s.page = parseInt(rest.slice(3), 10) || 0;
      sessionStore.set(userId, s);
      await renderWho(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('w:')) { await chooseTarget(bot, chatId, userId, s, parseInt(rest.slice(2), 10)); return true; }

    if (rest === 'all' && s.step === 'which' && s.pickable.length) {
      s.chosen = s.pickable.slice();
      s.step = 'often';
      sessionStore.set(userId, s);
      await renderOften(bot, chatId, userId);
      return true;
    }
    if (rest === 'pick' && s.step === 'which' && s.pickable.length) {
      s.step = 'pick';
      s.ticked = [];
      s.tpage = 0;
      sessionStore.set(userId, s);
      await renderPick(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('t:') && s.step === 'pick') {
      const i = parseInt(rest.slice(2), 10);
      if (Number.isInteger(i) && i >= 0 && i < s.pickable.length) {
        const at = s.ticked.indexOf(i);
        if (at >= 0) s.ticked.splice(at, 1); else s.ticked.push(i);
        sessionStore.set(userId, s);
      }
      await renderPick(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('tp:') && s.step === 'pick') {
      s.tpage = parseInt(rest.slice(3), 10) || 0;
      sessionStore.set(userId, s);
      await renderPick(bot, chatId, userId);
      return true;
    }
    if (rest === 'go' && s.step === 'pick' && s.ticked.length) {
      s.chosen = s.ticked.slice().sort((a, b) => a - b).map((i) => s.pickable[i]).filter(Boolean);
      s.step = 'often';
      sessionStore.set(userId, s);
      await renderOften(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('c:') && s.step === 'often' && s.chosen.length) {
      const minutes = parseInt(rest.slice(2), 10);
      if (INTERVALS.some(([min]) => min === minutes)) {
        await doAssign(bot, chatId, messageId, userId, s, minutes);
        return true;
      }
    }
    // A tap that does not fit the step (an old button): redraw where the session is.
    await renderStep(bot, chatId, userId);
    return true;
  } catch (e) {
    logger.warn(`photoWorkFlow: ${data} failed: ${e.message}`);
    await answer('Something went wrong — try again.', true);
    return true;
  }
}

module.exports = {
  start,
  handleCallback,
  _internals: { SESSION_TYPE, NS, INTERVALS, LOCK_SELF, canUpload, loadPeople, departmentCodes, lockWarning },
};
