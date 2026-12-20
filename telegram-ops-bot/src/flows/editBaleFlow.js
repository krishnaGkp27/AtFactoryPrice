'use strict';

/**
 * editBaleFlow — EDB-1 ✏️ Edit Bale (owner, 02-Sep-2026).
 *
 * The bale card is a picture of the sheet. When the physical bale differs
 * (the 6061 case: a 60-yd than that is really two 30-yd pieces), an admin
 * corrects the CARD in place until it matches the goods, and that becomes
 * ONE dual-admin approval. On approval the bot performs the matching
 * Update / Create on the Inventory sheet (services/baleEditService).
 *
 *   type the bale number → (pick the physical bale if the number lives in
 *   two stores / containers) → the card: header chips (design · shade ·
 *   indent), one chip per than, ➕ Add a than, 📎 Label photo, ✅ Send →
 *   two admins approve → the sheet changes.
 *
 * Tap-first: yards are the one genuine number — chips offer the lengths
 * already in the bale; a typed number is the fallback, validated. Status,
 * customer, price and warehouse are not editable here (other doors).
 *
 * Callback namespace `edb:`:
 *   edb:g:<i>          pick physical bale i (same number, two stores/containers)
 *   edb:t:<row>        open than on sheet row <row>       edb:y:<row>:<yd>  set its yards
 *   edb:yo:<row>       type a number for it               edb:yk:<row>      keep the original
 *   edb:add            add a than → chips                 edb:ay:<yd> / edb:ao   pick / type
 *   edb:ar:<i>         drop pending new than i
 *   edb:f:<field>      edit design|shade|indent           edb:fs:<n>        pick a shade tab
 *   edb:fk             keep the current header value
 *   edb:photo          attach the label photo             edb:send          submit
 *   edb:card           back to the card                   edb:back / edb:cancel / edb:noop
 *   edb:n              EDB-2: correct the bale number     edb:nk            keep the number it has
 *
 * EDB-2 (owner, 03-Dec-2026): the bale NUMBER may be corrected too, under
 * one rule — the new number is on no row of the sheet. Shortest path: type
 * "6061 to 6016", send the label photo, tap ✅ Send for approval.
 *
 * EDB-3 (owner, 15-Dec-2026): a number that ANOTHER bale carries opens the
 * switch card instead of the refusal, when the two bales may be switched
 * (services/baleSwitch: nothing ever sold from either, one store, one
 * container, nothing waiting on either). No button and no tile: the switch
 * lives in this number step alone. Two photos, one per bale, then
 *   edb:sws:<a>:<b>    ✅ Send for approval — only for the pair on the card
 *   edb:swp:<n>        📷 Replace <n> photo
 * Any other Edit Bale button, or a typed "<this bale> to <another number>",
 * drops the switch first and then acts as it always did.
 *
 * EDB-4 (owner, 20-Dec-2026): a sale entered on the wrong bale. When the
 * switch refuses the typed pair because a than was sold (or the typed bale
 * has nothing on the shelf), the sale correction is asked
 * (services/baleSaleMove): every sold than of the bale on the card (W) moves
 * to the typed bale (R), which must be whole on the shelf. Its card is to
 * the correction what the switch card is to the switch: nothing above it,
 * ONE photo (bale W still packed, with its label), then
 *   edb:mvs:<W>:<R>    ✅ Send for approval — only for the pair on the card
 *   edb:mvp            📷 Replace photo
 * Any other Edit Bale button, or a newly typed pair, drops it first, as for
 * the switch.
 */

const sessionStore = require('../utils/sessionStore');
const { makeRenderer, rowsFor, guardSession, chunk, mdEscape } = require('../utils/flowKit');
const inventoryRepository = require('../repositories/inventoryRepository');
const baleEdit = require('../services/baleEditService');
const baleSwitch = require('../services/baleSwitch');
const baleSaleMove = require('../services/baleSaleMove');
const auth = require('../middlewares/auth');
const logger = require('../utils/logger');
const { fmtQty } = require('../utils/format');
const fmtDate = require('../utils/formatDate');
const { upper } = require('../utils/text');

const SESSION_TYPE = 'edit_bale_flow';
const ACTION = 'edit_bale';
const TTL_MS = 30 * 60 * 1000;
/** A switch has two bales to walk to: its card lives an hour. */
const SWITCH_TTL_MS = 60 * 60 * 1000;
const MAX_CHIPS = 8;

/**
 * Legacy Markdown escape for the correction's texts, which print buyer
 * names. Unlike flowKit.mdEscape it leaves `]` alone: Telegram's legacy
 * Markdown prints a backslash before `]` (CART-PEEK, 16-Sep-2026).
 */
const mdText = (v) => String(v == null ? '' : v).replace(/([_*`[])/g, '\\$1');
const render = makeRenderer({});
const { cancelRow, menuRow } = rowsFor('edb');

async function photoRequired() {
  try {
    const s = await require('../repositories/settingsRepository').getAll();
    const v = s.EDIT_BALE_PHOTO_REQUIRED;
    return v === undefined || v === null || v === '' ? true : Number(v) !== 0;
  } catch (_) { return true; }
}

/* ── entry ───────────────────────────────────────────────────────────── */

async function start(bot, chatId, userId, messageId = null) {
  if (!auth.isAdmin(String(userId))) {
    await require('../utils/telegramUI').editOrSend(bot, chatId, messageId, '✏️ Edit Bale is admin-only.',
      { reply_markup: { inline_keyboard: [menuRow()] } });
    return;
  }
  const old = sessionStore.get(userId);
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: 'bale', ttlMs: TTL_MS,
    flowMessageId: messageId || (old && old.flowMessageId) || null,
  });
  await render(bot, chatId, userId,
    '✏️ *Edit Bale*\n\nType the bale number to correct — as printed on the label, e.g. *6061*.\nTo correct the number itself, type both: *6061 to 6016*. If another bale here carries it, the bot offers to switch the two.\n\n_You can change the design, shade, indent, the yards of each than, and add a than. Status, customer, price and warehouse have their own doors._',
    [cancelRow()]);
}

/* ── resolve the typed number ────────────────────────────────────────── */

/**
 * EDB-2 — "6061 to 6016" (also =>, ->, →, ➡, >, =): the bale and its new
 * number. Longest separators first, so "=>" is never read as "=" then ">".
 * `chained`: the new number itself holds another separator ("6061 to 6016
 * to 7000") — one new number is asked for.
 */
const RENUMBER_RE = /^\s*(.+?)(?:\s*(?:=>|->|→|➡️?|>|=)\s*|\s+to\s+)(.+?)\s*$/i;
function splitRenumber(raw) {
  const m = RENUMBER_RE.exec(String(raw || ''));
  if (!m) return null;
  return { old: m[1], want: m[2], chained: RENUMBER_RE.test(m[2]) };
}
const CHAINED_TEXT = '⚠️ Type one new number after to, e.g. 6061 to 6016.';
const NOT_DIGITS_TEXT = '⚠️ A bale number is digits only, 2 to 7 of them, e.g. 6016.';

/** Is `raw` (the part before "to") the number of the bale on the card? */
function isThisBale(session, raw) {
  const old = baleEdit.normaliseNumber(raw);
  return baleEdit.numberKey(old.ok ? old.value : raw) === baleEdit.numberKey(session.packageNo);
}

/**
 * The example new number in a hint: never the bale's own number, the number
 * just typed, or the new number already asked for (it may have been refused).
 */
function exampleNumber(session, typed) {
  const avoid = new Set([session.packageNo, typed, session.edits && session.edits.number, ...(session._refused || [])]
    .filter((v) => v != null && String(v).trim() !== '').map((v) => {
      const n = baleEdit.normaliseNumber(v);
      return baleEdit.numberKey(n.ok ? n.value : v);
    }));
  return ['6016', '6061', '7016', '8016', '9016'].find((x) => !avoid.has(baleEdit.numberKey(x))) || 'the new number';
}

async function resolveBale(bot, chatId, userId, raw, { preferRows = null } = {}) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const pair = splitRenumber(raw);
  delete session._wantNumber;
  if (pair) { session._wantNumber = pair.want.trim(); raw = pair.old; }
  sessionStore.set(userId, session);
  const num = String(raw || '').trim().replace(/\s+/g, '').slice(0, 24);
  if (!num) { await start(bot, chatId, userId); return; }
  let rows = [];
  let all = [];
  try { all = await inventoryRepository.getAll(); rows = all.filter((r) => upper(r.packageNo) === upper(num)); } catch (e) {
    logger.warn(`editBaleFlow.resolve: ${e.message}`);
  }
  if (!rows.length) {
    await render(bot, chatId, userId,
      `✏️ *Edit Bale*\n\nNo bale *${mdEscape(num)}* on the sheet. Check the number on the label and type it again.`,
      [cancelRow()]);
    return;
  }
  const groups = [...baleEdit.groupPhysical(rows).values()];
  if (groups.length === 1) { await loadBale(bot, chatId, userId, groups[0]); return; }
  // EDB-4 — the other-way-round line named ONE bale (the one that holds the
  // sales). When its number lives in more than one place, that bale is
  // opened, not asked about again: the group that holds its rows.
  if (preferRows && preferRows.length) {
    const want = new Set(preferRows.map(String));
    const mine = groups.filter((g) => g.some((r) => want.has(String(r.rowIndex))));
    if (mine.length === 1) { await loadBale(bot, chatId, userId, mine[0]); return; }
  }
  // EDB-2 — "6061 to 6016" on a bale whose thans sit in two stores: when
  // every group is the SAME bale (numberScope), there is nothing to ask.
  if (session._wantNumber) {
    const one = sameBale(all, groups);
    if (one) { await loadBale(bot, chatId, userId, one); return; }
  }
  // Same printed number in two stores / containers — the operator says which (rule 6).
  session.step = 'group';
  session._groups = groups.map((g) => g.map((r) => r.rowIndex));
  sessionStore.set(userId, session);
  const chips = groups.map((g, i) => {
    const f = g[0];
    return [{ text: `${f.warehouse || '?'} · ${f.design || '?'}${f.arrivalBatch ? ` · 📦 ${f.arrivalBatch}` : ''} · ${g.length} than(s)`, callback_data: `edb:g:${i}` }];
  });
  await render(bot, chatId, userId,
    `✏️ *Edit Bale ${mdEscape(num)}*\n\nThis number lives in more than one place. Which physical bale is on the label in front of you?`,
    [...chips, cancelRow()]);
}

/**
 * The group to open when every group of the number is ONE bale (one group's
 * numberScope holds every row of all of them): the one with a row on the
 * shelf, else the largest. Null when they are different bales.
 */
function sameBale(all, groups) {
  const every = new Set(groups.flat().map((r) => String(r.rowIndex)));
  const isOne = groups.some((g) => {
    const sc = baleEdit.numberScope(all, { packageNo: g[0].packageNo, warehouse: g[0].warehouse, baleKey: require('../services/baleIdentity').baleKey(g[0]) });
    const inScope = new Set(sc.rows.map((r) => String(r.rowIndex)));
    return [...every].every((i) => inScope.has(i));
  });
  if (!isOne) return null;
  const avail = groups.find((g) => g.some((r) => String(r.status || '').toLowerCase() === 'available'));
  return avail || [...groups].sort((a, b) => b.length - a.length)[0];
}

async function loadBale(bot, chatId, userId, rows) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const snap = baleEdit.snapshotOf(rows);
  const first = rows[0];
  session.step = 'card';
  session.packageNo = snap[0].packageNo;
  session.warehouse = snap[0].warehouse;
  session.arrivalBatch = snap[0].arrivalBatch;
  session.baleKey = require('../services/baleIdentity').baleKey(first);
  session.pricePerYard = Number(first.pricePerYard) || 0;
  session.rows = snap;
  session.edits = { header: {}, yards: {}, add: [] };
  session.photoFileId = '';
  session.photoKind = '';
  session.numberRows = [];
  session.numberLeft = [];
  delete session.sw;
  delete session.mv;
  delete session._otherWay;
  session.ttlMs = TTL_MS;
  const want = session._wantNumber;
  delete session._wantNumber;
  sessionStore.set(userId, session);
  // EDB-2 — "6061 to 6016": the new number is read as if typed on its own screen.
  if (want) { await acceptNumber(bot, chatId, userId, want); return; }
  await showCard(bot, chatId, userId);
}

/* ── the card ────────────────────────────────────────────────────────── */

function headerNow(session) {
  const h = session.edits.header || {};
  const f = session.rows[0] || {};
  return { design: h.design || f.design, shade: h.shade || f.shade, indent: h.indent || f.indent };
}

/** The number chip, exactly as the card prints it. */
function numberChip(plan) {
  return plan.number ? `🔢 ${plan.number.from} → ${plan.number.to} ✎` : '🔢 Bale number';
}

async function showCard(bot, chatId, userId, note = '', top = '') {
  const session = sessionStore.get(userId);
  if (!session || !session.rows) return;
  session.step = 'card';
  sessionStore.set(userId, session);
  const plan = baleEdit.buildPlan(session.rows, session.edits, session.numberRows);
  const h = headerNow(session);
  const hdr = session.rows[0];
  const changed = plan.changeCount > 0;

  let text = top ? `${top}\n\n` : '';
  text += `✏️ *Edit Bale ${mdEscape(session.packageNo)}* · ${mdEscape(h.design || '—')}${h.shade ? ` · #${mdEscape(h.shade)}` : ''} · ${mdEscape(session.warehouse || '—')}\n`;
  text += `Indent: ${mdEscape(h.indent || '—')}${session.arrivalBatch ? ` · 📦 ${mdEscape(session.arrivalBatch)}` : ''}\n`;
  if (plan.number) text += numberLines(session, plan);
  text += `${plan.before.thans} thans · ${fmtQty(plan.before.yards)} yd`;
  if (changed && (plan.after.thans !== plan.before.thans || plan.after.yards !== plan.before.yards)) {
    text += `  →  *${plan.after.thans} thans · ${fmtQty(plan.after.yards)} yd*`;
  }
  for (const f of Object.keys(plan.header)) text += `\n${f}: ${mdEscape(hdr[f] || '—')} → *${mdEscape(plan.header[f])}*`;
  text += '\n';
  for (const r of session.rows) {
    const yc = plan.yardChanges.find((c) => c.rowIndex === r.rowIndex);
    const yd = yc ? `${yc.from} → *${yc.to}* yd` : `${r.yards} yd`;
    const st = r.status === 'sold' ? `🔴 sold → ${mdEscape(r.soldTo || '?')}${r.soldDate ? ` (${fmtDate(r.soldDate)})` : ''}`
      : r.status === 'in_transit' ? '🚚 in transit' : '🟢';
    text += `\n#${r.thanNo} · ${yd} · ${st}`;
  }
  for (const a of plan.adds) text += `\n🆕 #${a.thanNo} · *${a.yards}* yd · 🟢 new`;
  text += `\n\n📎 Label photo: ${session.photoFileId ? '✅ attached' : '❗ needed'}`;
  if (plan.soldYardsChanged) text += '\n⚠️ A sold than changes yards — the customer was billed for the old figure. Reconcile later; not part of this edit.';
  text += `\n_${plan.changeCount} change(s) pending_`;
  if (note) text += `\n${note}`;

  const rows = [];
  rows.push([{ text: numberChip(plan), callback_data: 'edb:n' }]);
  rows.push([
    { text: `🧵 ${h.design || 'Design'}`, callback_data: 'edb:f:design' },
    { text: `🎨 #${h.shade || '?'}`, callback_data: 'edb:f:shade' },
    { text: `🧾 ${h.indent || 'Indent'}`, callback_data: 'edb:f:indent' },
  ]);
  const thanChips = session.rows.map((r) => {
    const yc = plan.yardChanges.find((c) => c.rowIndex === r.rowIndex);
    return { text: `#${r.thanNo} · ${yc ? yc.to : r.yards} yd${yc ? ' ✎' : ''}`, callback_data: `edb:t:${r.rowIndex}` };
  });
  rows.push(...chunk(thanChips, 2));
  plan.adds.forEach((a, i) => rows.push([{ text: `🆕 #${a.thanNo} · ${a.yards} yd  ✖ drop`, callback_data: `edb:ar:${i}` }]));
  rows.push([{ text: '➕ Add a than', callback_data: 'edb:add' }]);
  rows.push([{ text: session.photoFileId ? '📎 Replace label photo' : '📎 Label photo', callback_data: 'edb:photo' }]);
  if (changed) rows.push([{ text: `✅ Send for approval (${plan.changeCount})`, callback_data: 'edb:send' }]);
  rows.push([{ text: '⬅ Another bale', callback_data: 'edb:back' }], cancelRow());
  await render(bot, chatId, userId, text, rows);
}

/* ── yards ───────────────────────────────────────────────────────────── */

function yardChips(session) {
  const seen = new Set();
  for (const r of session.rows) seen.add(r.yards);
  for (const v of Object.values(session.edits.yards || {})) { const n = baleEdit.parseYards(v); if (n) seen.add(n); }
  for (const a of session.edits.add || []) { const n = baleEdit.parseYards(a.yards); if (n) seen.add(n); }
  return [...seen].filter((n) => n > 0).sort((a, b) => a - b).slice(0, MAX_CHIPS);
}

async function openThan(bot, chatId, userId, rowIndex) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const r = (session.rows || []).find((x) => String(x.rowIndex) === String(rowIndex));
  if (!r) { await showCard(bot, chatId, userId); return; }
  if (r.status === 'in_transit') { await showCard(bot, chatId, userId, '🚚 That than is in transit — it can be edited once it is received.'); return; }
  session.step = 'yards';
  session._row = r.rowIndex;
  sessionStore.set(userId, session);
  const cur = session.edits.yards[r.rowIndex];
  const chips = yardChips(session).map((y) => ({ text: `${y} yd`, callback_data: `edb:y:${r.rowIndex}:${y}` }));
  const rows = chunk(chips, 4);
  rows.push([{ text: '✏️ Other number', callback_data: `edb:yo:${r.rowIndex}` }]);
  if (cur != null) rows.push([{ text: `↩ Keep the original (${r.yards} yd)`, callback_data: `edb:yk:${r.rowIndex}` }]);
  rows.push([{ text: '⬅ Back to card', callback_data: 'edb:card' }]);
  await render(bot, chatId, userId,
    `✏️ *Bale ${mdEscape(session.packageNo)} · than #${r.thanNo}* — now *${r.yards} yd*${r.status === 'sold' ? ` (sold → ${mdEscape(r.soldTo || '?')})` : ''}\n\nWhat does the label / the piece say?`,
    rows);
}

async function openAdd(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'add';
  sessionStore.set(userId, session);
  const chips = yardChips(session).map((y) => ({ text: `${y} yd`, callback_data: `edb:ay:${y}` }));
  const rows = chunk(chips, 4);
  rows.push([{ text: '✏️ Other number', callback_data: 'edb:ao' }]);
  rows.push([{ text: '⬅ Back to card', callback_data: 'edb:card' }]);
  await render(bot, chatId, userId,
    `✏️ *Bale ${mdEscape(session.packageNo)}* — add a than\n\nHow many yards is the extra piece? It becomes the next than number, available.`,
    rows);
}

/* ── header fields ───────────────────────────────────────────────────── */

const FIELD_LABEL = { design: 'design number', shade: 'shade (colour) number', indent: 'indent' };

async function openField(bot, chatId, userId, field) {
  const session = sessionStore.get(userId);
  if (!session || !baleEdit.EDITABLE_HEADER.includes(field)) return;
  session.step = 'field';
  session._field = field;
  sessionStore.set(userId, session);
  const h = headerNow(session);
  const rows = [];
  if (field === 'shade') {
    try {
      const asset = await require('../repositories/designAssetsRepository').findActive(h.design, session.arrivalBatch);
      const tabs = ((asset && asset.shades) || []).slice(0, MAX_CHIPS);
      if (tabs.length) rows.push(...chunk(tabs.map((s) => ({ text: `${s.number}${s.name ? ` - ${s.name}` : ''}`, callback_data: `edb:fs:${s.number}` })), 2));
    } catch (_) { /* typed only */ }
  }
  if (session.edits.header[field]) rows.push([{ text: `↩ Keep ${session.rows[0][field] || '—'}`, callback_data: 'edb:fk' }]);
  rows.push([{ text: '⬅ Back to card', callback_data: 'edb:card' }]);
  await render(bot, chatId, userId,
    `✏️ *Bale ${mdEscape(session.packageNo)}* — ${FIELD_LABEL[field]}\nNow: *${mdEscape(h[field] || '—')}*\n\n${field === 'shade' && rows.length > 2 ? 'Tap the tab number from the shade book, or type it.' : 'Type it exactly as printed on the label.'}`,
    rows);
}

/* ── EDB-2: the bale number ──────────────────────────────────────────── */

/** "2 of them at Lagos (sold)" — the thans of this bale outside its store. */
function elsewhereText(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const wh = String(r.warehouse || '?').trim() || '?';
    if (!by.has(wh)) by.set(wh, { n: 0, st: new Set() });
    const g = by.get(wh);
    g.n += 1;
    g.st.add(String(r.status || 'available').toLowerCase() === 'in_transit' ? 'in transit' : (String(r.status || '').toLowerCase() || 'available'));
  }
  return [...by.entries()].map(([wh, g], i) => `${g.n}${i === 0 ? ' of them' : ''} at ${mdEscape(wh)} (${[...g.st].join(', ')})`).join(', ');
}

/** The card's lines for a pending number change. */
function numberLines(session, plan) {
  let t = `Bale number: ${mdEscape(plan.number.from)} → *${mdEscape(plan.number.to)}*\n`;
  const extra = session.numberRows || [];
  if (extra.length) t += `all ${session.rows.length + extra.length} thans of this bale, ${elsewhereText(extra)}\n`;
  const left = session.numberLeft || [];
  if (left.length) {
    const stores = [...new Set(left.map((r) => String(r.warehouse || '?').trim() || '?'))].map(mdEscape).join(', ');
    t += `⚠️ Another bale ${mdEscape(plan.number.from)} of this design at ${stores} keeps its number.\n`;
  }
  return t;
}

const slim = (r) => ({
  rowIndex: r.rowIndex, baleUid: String(r.baleUid || ''), thanNo: Number(r.thanNo) || 0,
  status: String(r.status || '').toLowerCase() || 'available', warehouse: String(r.warehouse || ''), packageNo: String(r.packageNo || ''),
});

/** The rows of the bale outside the card's own rows, and the same-key rows of another bale. */
function scopeFor(session, all) {
  const scope = baleEdit.numberScope(all, { packageNo: session.packageNo, warehouse: session.warehouse, baleKey: session.baleKey });
  const mine = new Set((session.rows || []).map((r) => String(r.rowIndex)));
  return {
    scope,
    numberRows: scope.rows.filter((r) => !mine.has(String(r.rowIndex))).map(slim),
    numberLeft: scope.left.map(slim),
  };
}

/**
 * The number step. `refused` = a refusal is shown above it: the prompt is
 * then drawn without the sentence about a switch (the refusal says why not).
 */
async function openNumber(bot, chatId, userId, note = '', { refused = false } = {}) {
  const session = sessionStore.get(userId);
  if (!session || !session.rows) return;
  session.step = 'number';
  sessionStore.set(userId, session);
  const rows = [];
  if (session.edits.number) rows.push([{ text: `↩ Keep ${session.packageNo}`, callback_data: 'edb:nk' }]);
  rows.push([{ text: '⬅ Back to card', callback_data: 'edb:card' }]);
  await render(bot, chatId, userId,
    `${note ? `${note}\n\n` : ''}✏️ *Bale ${mdEscape(session.packageNo)}* — bale number\nNow: *${mdEscape(session.packageNo)}*\n\nType the number printed on the bale.${refused ? '' : ' If another bale here carries it, the bot offers to switch the two.'}`,
    rows);
}

/** Is `now` (the session read after an await) still this flow on the bale `was` was on? */
function stillOnBale(now, was) {
  return !!(now && now.rows && now.type === SESSION_TYPE
    && String(now.packageNo) === String(was.packageNo) && String(now.warehouse || '') === String(was.warehouse || ''));
}

/**
 * A typed new number: the one rule (not in the sheet) and the two holds,
 * read from the sheet and the queue now. Accepted → straight to the label
 * photo when one is still needed, else the card.
 */
async function acceptNumber(bot, chatId, userId, raw) {
  const session = sessionStore.get(userId);
  if (!session || !session.rows) return;
  const n = baleEdit.normaliseNumber(raw);
  if (!n.ok) {
    // `raw` is already what follows "to" (the number step hands a plain pair
    // over as its new number), so a separator left in it is a second one.
    const chained = !!splitRenumber(raw);
    await openNumber(bot, chatId, userId, chained ? CHAINED_TEXT : NOT_DIGITS_TEXT);
    return;
  }
  if (baleEdit.numberKey(n.value) === baleEdit.numberKey(session.packageNo)) {
    delete session.edits.number;
    session.numberRows = []; session.numberLeft = [];
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId, `The bale number stays *${mdEscape(session.packageNo)}* — that is the number it has now.`);
    return;
  }
  let all; let pending;
  try {
    // The queue first: a request that finishes between the two reads is seen by one of them.
    pending = await require('../repositories/approvalQueueRepository').getAllPending();
    all = await inventoryRepository.getAll(true);
  } catch (e) {
    logger.warn(`editBaleFlow.acceptNumber: ${e.message}`);
    if (!stillOnBale(sessionStore.get(userId), session)) return;
    await openNumber(bot, chatId, userId, '⚠️ Could not check the sheet and the open requests just now. Try again in a minute.');
    return;
  }
  const s = scopeFor(session, all);
  const problem = baleEdit.numberProblem({
    to: n.value, from: session.packageNo, scopeRows: s.scope.rows, allRows: all, pending,
    self: { packageNo: session.packageNo, warehouse: session.warehouse },
  });
  // EDB-3 — the number is on another row of the sheet: is that another bale
  // this one may be switched with? (The bale history is read only then.)
  let sw = null;
  let mv = null;
  if (problem && problem.code === 'taken') {
    sw = await baleSwitch.judge({
      all, pending, typed: n.value, askerId: userId,
      self: { packageNo: session.packageNo, warehouse: session.warehouse, baleKey: session.baleKey },
    });
    // A bale whose rows hold its number in two forms can never be switched:
    // said now, not after two photos and ✅ Send.
    if (sw.ok) {
      try {
        const forms = await baleSwitch.storedForms(sw.a, sw.b);
        if (!forms.ok) sw = { ok: false, code: 'forms', line: `A switch is not possible: ${forms.reason}` };
      } catch (e) {
        logger.warn(`editBaleFlow.acceptNumber: stored numbers not read — ${e.message}`);
        sw = { ok: false, code: 'unreadable', line: baleSwitch.UNREADABLE_LINE };
      }
    } else if (sw.code === 'sold' || sw.code === 'no_shelf') {
      // EDB-4 — a than was sold: is it a sale entered on the wrong bale?
      mv = await judgeSaleMove({ all, pending, typed: n.value, userId, session });
    }
  }
  // The reads above are awaited: a ❌ Cancel, ⬅ Back or another bale tapped
  // meanwhile replaced the session. Write only to the session as it is NOW,
  // and only while it is still this flow on this bale.
  const fresh = sessionStore.get(userId);
  if (!stillOnBale(fresh, session)) return;
  // EDB-4 — this number is being answered now: an earlier other-way-round
  // line is no longer the answer on screen, so its pair is no longer a door.
  delete fresh._otherWay;
  if (sw && sw.ok) {
    // A switch is sent on its own: nothing else rides with it.
    const rest = baleEdit.buildPlan(fresh.rows, { ...fresh.edits, number: undefined }, []);
    if (rest.changeCount) {
      await openNumber(bot, chatId, userId, '⚠️ Send or drop the other changes first. A switch is sent on its own.', { refused: true });
      return;
    }
    await openSwitch(bot, chatId, userId, sw);
    return;
  }
  if (mv && mv.ok) {
    // A sale correction is sent on its own too.
    const rest = baleEdit.buildPlan(fresh.rows, { ...fresh.edits, number: undefined }, []);
    if (rest.changeCount) {
      await openNumber(bot, chatId, userId, '⚠️ Send or drop the other changes first. A sale correction is sent on its own.', { refused: true });
      return;
    }
    await openSaleMove(bot, chatId, userId, mv);
    return;
  }
  if (problem) {
    fresh._refused = [...(fresh._refused || []), n.value].slice(-3);
    // EDB-4 — the other-way-round line names a pair to type: typed on this
    // screen, it opens that bale (handleText), as if typed at the door.
    // It carries both numbers as the sheet stores them (`06147` typed is
    // still bale 6147), and lives until the next tap or typed line.
    if (mv && mv.code === 'reverse') fresh._otherWay = { old: mv.other || n.value, want: fresh.packageNo, rows: mv.rows || [] };
    sessionStore.set(userId, fresh);
    // EDB-4 — the correction's own two sentences say why, and nothing else:
    // the number rule and the switch are not what the admin was after.
    if (mv && mv.line) {
      // Two bales recorded differently may have been typed for a switch: its
      // own reason (a than was sold) follows the correction's two sentences.
      const either = MV_NOT_ALIKE.has(mv.code) && sw && sw.line
        ? `\n${mdText(String(sw.line).replace(/^A switch is not possible:/, 'A switch is not possible either:'))}` : '';
      await openNumber(bot, chatId, userId, `⚠️ ${mdText(mv.line)}${either}`, { refused: true });
      return;
    }
    // Today's refusal as it is, and one line under it saying why a switch
    // is not possible; a history that could not be read says only that.
    const lines = !sw ? [problem.message] : (sw.code === 'unreadable' ? [sw.line] : [problem.message, sw.line]);
    await openNumber(bot, chatId, userId, `⚠️ ${lines.map(mdEscape).join('\n')}`, { refused: true });
    return;
  }
  fresh.edits.number = n.value;
  fresh.numberRows = s.numberRows;
  fresh.numberLeft = s.numberLeft;
  sessionStore.set(userId, fresh);
  if (!fresh.photoFileId && await photoRequired()) {
    fresh.step = 'photo';
    fresh.photoPrompt = `✏️ *Edit Bale ${mdEscape(fresh.packageNo)}*\n\nBale number: ${mdEscape(fresh.packageNo)} → *${mdEscape(n.value)}*\nNow send a picture of the label showing *${mdEscape(n.value)}*.`;
    sessionStore.set(userId, fresh);
    await render(bot, chatId, userId, fresh.photoPrompt, [[{ text: '⬅ Back to card', callback_data: 'edb:card' }]]);
    return;
  }
  await showCard(bot, chatId, userId);
}

/* ── EDB-3: switch two bales ─────────────────────────────────────────── */

const OUT_OF_DATE = 'This switch card is out of date. Open ✏️ Edit Bale again.';
/** Every change to a switch being prepared (a new card, a photo, a replace) gets a new revision: ✅ Send sends only what its own tap saw. */
let _swRev = 0;
const nextRev = () => { _swRev += 1; return _swRev; };

/**
 * Forget a switch, or a sale correction (EDB-4), that was being prepared
 * (its photos included); the bale's own card is as it was.
 */
function dropSwitch(session) {
  if (!session || (!session.sw && !session.mv)) return false;
  delete session.sw;
  delete session.mv;
  if (session.step === 'photo' || session.step === 'switch') session.step = 'card';
  session.ttlMs = TTL_MS;
  return true;
}

const samePair = (aj, a, b) => !!aj && baleEdit.numberKey(aj.a.packageNo) === baleEdit.numberKey(a)
  && baleEdit.numberKey(aj.b.packageNo) === baleEdit.numberKey(b);
const hasPhoto = (aj, n) => (aj.photos || []).some((p) => baleEdit.numberKey(p.bale) === baleEdit.numberKey(n));

/**
 * The typed number is another bale's and the two may be switched: the switch
 * card opens at once. A number correction accepted earlier on this card is
 * dropped (the switch replaces it); a label photo already held is not used
 * (the switch asks for both of its own).
 */
async function openSwitch(bot, chatId, userId, sw) {
  const session = sessionStore.get(userId);
  if (!session || !session.rows) return;
  delete session.edits.number;
  session.numberRows = [];
  session.numberLeft = [];
  delete session.mv;
  session.sw = {
    aj: baleSwitch.payloadFor({ a: sw.a, b: sw.b, photos: [], userId }),
    ask: sw.a.label,
    uniq: {},
    rev: nextRev(),
  };
  session.ttlMs = SWITCH_TTL_MS;
  sessionStore.set(userId, session);
  await showSwitch(bot, chatId, userId);
}

/** The switch card: the layout the owner approved (15-Dec-2026), nothing above it. */
async function showSwitch(bot, chatId, userId, note = '') {
  const session = sessionStore.get(userId);
  if (!session || !session.sw) return;
  const { aj, ask } = session.sw;
  const A = aj.a.packageNo;
  const B = aj.b.packageNo;
  // The main controller hands this flow a picture only at step `photo`, so
  // the switch card stays on it. Whose picture it is, or that none is asked
  // for (both are held), is the switch's own `ask`.
  session.step = 'photo';
  sessionStore.set(userId, session);
  let text = mdEscape(baleSwitch.doorCard(aj, ask));
  if (note) text += `\n\n${note}`;
  const rows = [];
  if (hasPhoto(aj, A) && hasPhoto(aj, B)) rows.push([{ text: '✅ Send for approval', callback_data: `edb:sws:${A}:${B}` }]);
  const replace = [A, B].filter((n) => hasPhoto(aj, n) && baleEdit.numberKey(n) !== baleEdit.numberKey(ask))
    .map((n) => ({ text: `📷 Replace ${n} photo`, callback_data: `edb:swp:${n}` }));
  if (replace.length) rows.push(replace);
  rows.push([{ text: '⬅ Back to card', callback_data: 'edb:card' }, { text: '❌ Cancel', callback_data: 'edb:cancel' }]);
  await render(bot, chatId, userId, text, rows);
}

/** A picture for the bale the switch card asks for. One at a time; the same file twice is refused. */
async function switchPhoto(bot, chatId, userId, msg) {
  const session = sessionStore.get(userId);
  if (!session || !session.sw) return false;
  if (!session.sw.ask) {
    // Both photos are held: a further picture is taken for neither bale.
    const held = session.sw.aj;
    await showSwitch(bot, chatId, userId,
      `📷 Both photos are held. To change one, tap *Replace ${mdEscape(held.a.packageNo)} photo* or *Replace ${mdEscape(held.b.packageNo)} photo* first.`);
    return true;
  }
  const sw = session.sw;
  const { aj, ask } = sw;
  const other = baleEdit.numberKey(ask) === baleEdit.numberKey(aj.a.packageNo) ? aj.b.packageNo : aj.a.packageNo;
  // Two pictures sent together: the bot cannot tell which picture is which bale.
  if (msg.media_group_id) {
    if (sw.album !== String(msg.media_group_id)) {
      sw.album = String(msg.media_group_id);
      sessionStore.set(userId, session);
      await showSwitch(bot, chatId, userId, `⚠️ Send one photo at a time: first bale ${mdEscape(ask)}.`);
    }
    return true;
  }
  let fileId; let kind; let uniq;
  if (msg.document) {
    if (!/^image\//i.test(String(msg.document.mime_type || ''))) {
      await showSwitch(bot, chatId, userId, '⚠️ Send a picture of the bale (a photo or an image file).');
      return true;
    }
    fileId = msg.document.file_id; kind = 'document'; uniq = msg.document.file_unique_id || fileId;
  } else if (Array.isArray(msg.photo) && msg.photo.length) {
    const p = msg.photo[msg.photo.length - 1];
    fileId = p.file_id; kind = 'photo'; uniq = p.file_unique_id || fileId;
  } else return false;
  if (hasPhoto(aj, other) && sw.uniq[baleEdit.numberKey(other)] === uniq) {
    await showSwitch(bot, chatId, userId, `⚠️ That is the same picture as bale ${mdEscape(other)}. Send the photo of bale ${mdEscape(ask)}.`);
    return true;
  }
  aj.photos = [...(aj.photos || []).filter((p) => baleEdit.numberKey(p.bale) !== baleEdit.numberKey(ask)), { bale: ask, file_id: fileId, kind }];
  // Photos in the order of the card: the bale that was opened first.
  aj.photos.sort((x, y) => (baleEdit.numberKey(x.bale) === baleEdit.numberKey(aj.a.packageNo) ? 0 : 1) - (baleEdit.numberKey(y.bale) === baleEdit.numberKey(aj.a.packageNo) ? 0 : 1));
  sw.uniq[baleEdit.numberKey(ask)] = uniq;
  sw.ask = hasPhoto(aj, other) ? '' : other;
  sw.rev = nextRev();
  sessionStore.set(userId, session);
  await showSwitch(bot, chatId, userId);
  return true;
}

/**
 * ✅ Send for approval on the switch card. Acts only for the pair the
 * session holds now. The rule is checked again on a fresh read, and the
 * request carries both bales' rows exactly as the card showed them: if the
 * sheet changed since, nothing is sent and the card is drawn again.
 */
async function submitSwitch(bot, chatId, userId, a, b) {
  const session = sessionStore.get(userId);
  if (!session || !session.sw || !samePair(session.sw.aj, a, b)) { await bot.sendMessage(chatId, OUT_OF_DATE); return; }
  if (session._submitting) return;
  const held = session.sw.aj;
  const rev = session.sw.rev;
  const A = held.a.packageNo;
  const B = held.b.packageNo;
  if (!hasPhoto(held, A) || !hasPhoto(held, B)) {
    session.sw.ask = hasPhoto(held, A) ? B : A;
    sessionStore.set(userId, session);
    await showSwitch(bot, chatId, userId, '❗ Both photos are needed: each bale\'s label with its cloth.');
    return;
  }
  const approvalQueueRepository = require('../repositories/approvalQueueRepository');
  let pending; let all; let judged; let forms;
  try {
    // The queue first: a request that finishes between the two reads is seen by one of them.
    pending = await approvalQueueRepository.getAllPending();
    all = await inventoryRepository.getAll(true);
    judged = await baleSwitch.judge({
      all, pending, typed: B, askerId: userId,
      self: { packageNo: session.packageNo, warehouse: session.warehouse, baleKey: session.baleKey },
    });
    if (judged.ok) forms = await baleSwitch.storedForms(judged.a, judged.b);
  } catch (e) {
    logger.warn(`editBaleFlow.submitSwitch: ${e.message}`);
    if (!sessionStore.get(userId) || !sessionStore.get(userId).sw) return;
    await showSwitch(bot, chatId, userId, `⚠️ ${mdEscape(baleSwitch.UNREADABLE_LINE)}`);
    return;
  }
  const now = sessionStore.get(userId);
  if (!now || now.type !== SESSION_TYPE || !now.sw || !samePair(now.sw.aj, a, b)) return;
  // The pair typed again, or a photo replaced, while this was reading: the
  // card on screen is a newer one. Nothing is sent from the older tap.
  if (now.sw.rev !== rev) return;
  if (!judged.ok) { await showSwitch(bot, chatId, userId, `⚠️ ${mdEscape(judged.line)}`); return; }
  if (!forms.ok) { await showSwitch(bot, chatId, userId, `⚠️ ${mdEscape(`A switch is not possible: ${forms.reason}`)}`); return; }
  // The request carries the rows exactly as the card showed them.
  const moved = baleSwitch.notAsStored(held.a, { ok: true, rows: judged.a.rows }) || baleSwitch.notAsStored(held.b, { ok: true, rows: judged.b.rows });
  if (moved) {
    now.sw.aj = { ...baleSwitch.payloadFor({ a: judged.a, b: judged.b, photos: [], userId }), photos: held.photos };
    sessionStore.set(userId, now);
    await showSwitch(bot, chatId, userId, '⚠️ The sheet changed since this card was drawn. Check it and send again.');
    return;
  }
  const aj = baleSwitch.payloadFor({ a: judged.a, b: judged.b, photos: held.photos, userId });
  if (baleSwitch.tooLarge(aj)) {
    await showSwitch(bot, chatId, userId, '⚠️ These two bales hold too many thans for one request. Tell the developer.');
    return;
  }
  now._submitting = true;
  sessionStore.set(userId, now);
  await render(bot, chatId, userId, '⏳ Sending for approval…', []);
  const risk = await require('../risk/evaluate').evaluate({ action: baleSwitch.ACTION, userId: String(userId) });
  const requestId = require('../utils/idGenerator').requestId();
  try {
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, userId: String(userId), actionJSON: aj,
      riskReason: risk.reason || 'dual_admin_required',
      auditMeta: { a: A, b: B, warehouse: aj.warehouse },
    });
    if (raised && raised.ok === false) {
      const s = sessionStore.get(userId);
      if (s) { s._submitting = false; sessionStore.set(userId, s); }
      const ref = raised.twin && raised.twin.requestId ? ` (${mdEscape(require('../services/approvalCards').shortRequestRef(raised.twin.requestId))})` : '';
      await showSwitch(bot, chatId, userId, `⚠️ A switch of these two bales is already waiting for approval${ref}. Decide it first.`);
      return;
    }
    if (!raised.created) return;
    const approvalCards = require('../services/approvalCards');
    // Both photos to every other admin, whichever way they were sent, then the card.
    await approvalCards.forwardAttachmentsToAdmins(bot, requestId,
      baleSwitch.photosOf(aj).map((p) => ({ fileId: p.fileId, kind: p.kind, caption: p.caption })), String(userId));
    await require('../events/approvalEvents').notifyAdminsApprovalRequest(bot, requestId,
      await approvalCards.resolveUserLabel(userId, bot), baleSwitch.approvalSummary(aj),
      risk.reason || 'dual_admin_required', String(userId), {});
    const [l1, l2] = baleSwitch.nowLines(aj);
    await render(bot, chatId, userId,
      `⏳ *Submitted for approval*\n\n🔁 Switch bales *${mdEscape(A)}* and *${mdEscape(B)}* · ${mdEscape(aj.warehouse || '')}\n${mdEscape(l1.replace(' is now ', ' will read '))}\n${mdEscape(l2.replace(' is now ', ' will read '))}\nRequest: ${mdEscape(approvalCards.shortRequestRef(requestId))}\n\nA second admin must approve — you cannot approve your own. Nothing changes until they do.`,
      [menuRow()]);
    sessionStore.clear(userId);
  } catch (e) {
    logger.error(`editBaleFlow.submitSwitch failed: ${e.message}`);
    const s = sessionStore.get(userId);
    if (s) { s._submitting = false; sessionStore.set(userId, s); }
    await showSwitch(bot, chatId, userId, `⚠️ Could not send: ${mdEscape(e.message)} — tap ✅ Send again.`);
  }
}

/* ── EDB-4: a sale entered on the wrong bale ─────────────────────────── */

const MV_OUT_OF_DATE = 'This card is out of date. Open ✏️ Edit Bale again.';
/** The correction's refusals that say the two bales are recorded differently. */
const MV_NOT_ALIKE = new Set(['than_numbers', 'unpaired', 'shade', 'yards']);
const MV_NOT_THIS_DOOR = '⚠️ The sheet changed: this is no longer a sale on the wrong bale. Open ✏️ Edit Bale again.';

/**
 * A storedForms reason as the door's two short sentences on two lines:
 * "The number of bale … (rows 7, 8).\nMake them the same in the sheet first."
 */
function formsLine(reason) {
  const t = String(reason || '').trim();
  const s = t ? t[0].toUpperCase() + t.slice(1) : t;
  const i = s.indexOf('. ');
  return i >= 0 ? `${s.slice(0, i + 1)}\n${s.slice(i + 2)}` : `${s}\nOpen ✏️ Edit Bale again.`;
}

/**
 * The correction's question for the typed pair (W = the bale on the card,
 * R = the typed number), with the stored-forms check the switch also makes
 * at once. Never throws: a failed read is the could-not-check line.
 * @returns {Promise<{ok:true, a:object, b:object, pairs:Array<object>}|{ok:false, code:string, line?:string}>}
 */
async function judgeSaleMove({ all, pending, typed, userId, session }) {
  let mv;
  try {
    mv = await baleSaleMove.judge({
      all, pending, typed, askerId: userId,
      self: { packageNo: session.packageNo, warehouse: session.warehouse, baleKey: session.baleKey },
    });
  } catch (e) {
    logger.warn(`editBaleFlow.judgeSaleMove: ${e.message}`);
    return { ok: false, code: 'unreadable', line: baleSaleMove.UNREADABLE_LINE };
  }
  if (!mv.ok) return mv;
  try {
    const forms = await baleSwitch.storedForms(mv.a, mv.b);
    if (!forms.ok) return { ok: false, code: 'forms', line: formsLine(forms.reason) };
  } catch (e) {
    logger.warn(`editBaleFlow.judgeSaleMove: stored numbers not read — ${e.message}`);
    return { ok: false, code: 'unreadable', line: baleSaleMove.UNREADABLE_LINE };
  }
  return mv;
}

/** Do the pairs worked out now match the pairs the card holds? */
function samePairs(held, pairs) {
  const want = (held && Array.isArray(held.pairs)) ? held.pairs : [];
  const got = (pairs || []).map((p) => ({ than: p.than, a: p.a.rowIndex, b: p.b.rowIndex }));
  return want.length === got.length && got.every((p, i) => Number(want[i].than) === p.than
    && String(want[i].a) === String(p.a) && String(want[i].b) === String(p.b));
}

/**
 * The pair may be corrected: the card opens at once. A number correction
 * accepted earlier is dropped, a label photo already held is not used (the
 * correction asks for its own), a switch being prepared is forgotten.
 */
async function openSaleMove(bot, chatId, userId, mv) {
  const session = sessionStore.get(userId);
  if (!session || !session.rows) return;
  delete session.edits.number;
  session.numberRows = [];
  session.numberLeft = [];
  delete session.sw;
  session.mv = {
    aj: baleSaleMove.payloadFor({ a: mv.a, b: mv.b, photos: [], userId }),
    ask: mv.a.label,
    uniq: '',
    rev: nextRev(),
  };
  session.ttlMs = SWITCH_TTL_MS;
  sessionStore.set(userId, session);
  await showSaleMove(bot, chatId, userId);
}

/** The correction card: the layout the owner signed off (20-Dec-2026), nothing above it. */
async function showSaleMove(bot, chatId, userId, note = '') {
  const session = sessionStore.get(userId);
  if (!session || !session.mv) return;
  const { aj, ask } = session.mv;
  const W = aj.a.packageNo;
  const R = aj.b.packageNo;
  // The main controller hands this flow a picture only at step `photo`.
  session.step = 'photo';
  sessionStore.set(userId, session);
  let text = mdText(baleSaleMove.doorCard(aj, ask));
  if (note) text += `\n\n${note}`;
  const rows = [];
  if (hasPhoto(aj, W)) {
    rows.push([{ text: '✅ Send for approval', callback_data: `edb:mvs:${W}:${R}` }]);
    // While a new picture is asked for, Replace is the step already taken.
    rows.push([
      ...(ask ? [] : [{ text: '📷 Replace photo', callback_data: 'edb:mvp' }]),
      { text: '❌ Cancel', callback_data: 'edb:cancel' },
    ]);
  } else {
    rows.push([{ text: '⬅ Back to card', callback_data: 'edb:card' }, { text: '❌ Cancel', callback_data: 'edb:cancel' }]);
  }
  await render(bot, chatId, userId, text, rows);
}

/** The one picture: bale W still packed, with its label. */
async function saleMovePhoto(bot, chatId, userId, msg) {
  const session = sessionStore.get(userId);
  if (!session || !session.mv) return false;
  const mv = session.mv;
  const W = mv.aj.a.packageNo;
  if (!mv.ask) {
    await showSaleMove(bot, chatId, userId, '📷 The photo is held. To change it, tap *Replace photo* first.');
    return true;
  }
  if (msg.media_group_id) {
    if (mv.album !== String(msg.media_group_id)) {
      mv.album = String(msg.media_group_id);
      sessionStore.set(userId, session);
      await showSaleMove(bot, chatId, userId, `⚠️ Send one photo: bale ${mdText(W)}, still packed, with its label.`);
    }
    return true;
  }
  let fileId; let kind; let uniq;
  if (msg.document) {
    if (!/^image\//i.test(String(msg.document.mime_type || ''))) {
      await showSaleMove(bot, chatId, userId, '⚠️ Send a picture of the bale (a photo or an image file).');
      return true;
    }
    fileId = msg.document.file_id; kind = 'document'; uniq = msg.document.file_unique_id || fileId;
  } else if (Array.isArray(msg.photo) && msg.photo.length) {
    const p = msg.photo[msg.photo.length - 1];
    fileId = p.file_id; kind = 'photo'; uniq = p.file_unique_id || fileId;
  } else return false;
  mv.aj.photos = [{ bale: W, file_id: fileId, kind }];
  mv.uniq = uniq;
  mv.ask = '';
  mv.rev = nextRev();
  sessionStore.set(userId, session);
  await showSaleMove(bot, chatId, userId);
  return true;
}

/**
 * ✅ Send for approval on the correction card. Acts only for the pair the
 * session holds now. The rule is checked again on a fresh read, and the
 * request carries both bales' rows exactly as the card showed them: if the
 * sheet changed since, nothing is sent and the card is drawn again.
 */
async function submitSaleMove(bot, chatId, userId, w, r) {
  const session = sessionStore.get(userId);
  if (!session || !session.mv || !samePair(session.mv.aj, w, r)) { await bot.sendMessage(chatId, MV_OUT_OF_DATE); return; }
  if (session._submitting) return;
  const held = session.mv.aj;
  const rev = session.mv.rev;
  const W = held.a.packageNo;
  const R = held.b.packageNo;
  if (!hasPhoto(held, W)) {
    session.mv.ask = W;
    sessionStore.set(userId, session);
    await showSaleMove(bot, chatId, userId, `❗ The photo is needed: bale ${mdText(W)}, still packed, with its label.`);
    return;
  }
  const approvalQueueRepository = require('../repositories/approvalQueueRepository');
  let pending; let all; let judged; let forms;
  try {
    // The queue first: a request that finishes between the two reads is seen by one of them.
    pending = await approvalQueueRepository.getAllPending();
    all = await inventoryRepository.getAll(true);
    judged = await baleSaleMove.judge({
      all, pending, typed: R, askerId: userId,
      self: { packageNo: session.packageNo, warehouse: session.warehouse, baleKey: session.baleKey },
    });
    if (judged.ok) forms = await baleSwitch.storedForms(judged.a, judged.b);
  } catch (e) {
    logger.warn(`editBaleFlow.submitSaleMove: ${e.message}`);
    if (!sessionStore.get(userId) || !sessionStore.get(userId).mv) return;
    await showSaleMove(bot, chatId, userId, `⚠️ ${mdText(baleSaleMove.UNREADABLE_LINE)}`);
    return;
  }
  const now = sessionStore.get(userId);
  if (!now || now.type !== SESSION_TYPE || !now.mv || !samePair(now.mv.aj, w, r)) return;
  // A photo replaced, or the pair typed again, while this was reading: the
  // card on screen is a newer one. Nothing is sent from the older tap.
  if (now.mv.rev !== rev) return;
  if (!judged.ok) {
    await showSaleMove(bot, chatId, userId, judged.line ? `⚠️ ${mdText(judged.line)}` : MV_NOT_THIS_DOOR);
    return;
  }
  if (!forms.ok) { await showSaleMove(bot, chatId, userId, `⚠️ ${mdText(formsLine(forms.reason))}`); return; }
  // The request carries the rows exactly as the card showed them.
  const sent = baleSaleMove._internals.notAsSent({ aj: held, fresh: all });
  if (!sent.ok || !samePairs(held, judged.pairs)) {
    now.mv.aj = { ...baleSaleMove.payloadFor({ a: judged.a, b: judged.b, photos: [], userId }), photos: held.photos };
    sessionStore.set(userId, now);
    await showSaleMove(bot, chatId, userId, '⚠️ The sheet changed since this card was drawn. Check it and send again.');
    return;
  }
  const aj = baleSaleMove.payloadFor({ a: judged.a, b: judged.b, photos: held.photos, userId });
  if (baleSaleMove.tooLarge(aj)) {
    await showSaleMove(bot, chatId, userId, '⚠️ These two bales hold too many thans for one request. Tell the developer.');
    return;
  }
  now._submitting = true;
  sessionStore.set(userId, now);
  await render(bot, chatId, userId, '⏳ Sending for approval…', []);
  const risk = await require('../risk/evaluate').evaluate({ action: baleSaleMove.ACTION, userId: String(userId) });
  const requestId = require('../utils/idGenerator').requestId();
  try {
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, userId: String(userId), actionJSON: aj,
      riskReason: risk.reason || 'dual_admin_required',
      auditMeta: { from: W, to: R, warehouse: aj.warehouse },
    });
    if (raised && raised.ok === false) {
      const s = sessionStore.get(userId);
      if (s) { s._submitting = false; sessionStore.set(userId, s); }
      const ref = raised.twin && raised.twin.requestId ? ` (${mdText(require('../services/approvalCards').shortRequestRef(raised.twin.requestId))})` : '';
      await showSaleMove(bot, chatId, userId, `⚠️ A correction of these two bales is already waiting for approval${ref}. Decide it first.`);
      return;
    }
    if (!raised.created) return;
    const approvalCards = require('../services/approvalCards');
    // The photo to every other admin, whichever way it was sent, then the card.
    await approvalCards.forwardAttachmentsToAdmins(bot, requestId,
      baleSaleMove.photosOf(aj).map((p) => ({ fileId: p.fileId, kind: p.kind, caption: p.caption })), String(userId));
    await require('../events/approvalEvents').notifyAdminsApprovalRequest(bot, requestId,
      await approvalCards.resolveUserLabel(userId, bot), baleSaleMove.approvalSummary(aj),
      risk.reason || 'dual_admin_required', String(userId), {});
    const [l1, l2] = baleSaleMove.doneLines(aj);
    await render(bot, chatId, userId,
      `⏳ *Submitted for approval*\n\n🧾 Sales of *${mdText(W)}* move to *${mdText(R)}* · ${mdText(aj.warehouse || '')}\n${mdText(l1)}\n${mdText(l2)}\nRequest: ${mdText(approvalCards.shortRequestRef(requestId))}\n\nA second admin must approve. You cannot approve your own. Nothing changes until they do.`,
      [menuRow()]);
    sessionStore.clear(userId);
  } catch (e) {
    logger.error(`editBaleFlow.submitSaleMove failed: ${e.message}`);
    const s = sessionStore.get(userId);
    if (s) { s._submitting = false; sessionStore.set(userId, s); }
    await showSaleMove(bot, chatId, userId, `⚠️ Could not send: ${mdText(e.message)}. Tap ✅ Send again.`);
  }
}

/* ── text intake ─────────────────────────────────────────────────────── */

/** The 📎 Label photo step's prompt. */
function photoText(session) {
  return `📎 Send a picture of the label of bale *${mdEscape(session.packageNo)}* — a photo is fine here (it is evidence, not a catalogue picture).`;
}

async function handleText(bot, msg) {
  const userId = String(msg.from.id);
  const chatId = msg.chat.id;
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) return false;
  const text = String(msg.text || '').trim();
  if (!text) return false;
  if (session.step === 'bale') { await resolveBale(bot, chatId, userId, text); return true; }
  // EDB-4 — "Nothing of 6148 was sold. The sold thans are on 6147: type 6147
  // to 6148." That pair, typed on the screen that said so, opens bale 6147
  // and asks the number 6148 of it, exactly as at the door.
  // The line is the answer on screen only until the next tap or typed line:
  // whatever is typed now spends it.
  const way = session._otherWay;
  if (way) { delete session._otherWay; sessionStore.set(userId, session); }
  if (way && session.rows && session.step === 'number') {
    const typed = splitRenumber(text);
    if (typed && !typed.chained && baleEdit.numberKey(typed.old) === baleEdit.numberKey(way.old)
      && baleEdit.numberKey(typed.want) === baleEdit.numberKey(way.want)) {
      // Opening the other bale drops what was changed on this card and not
      // sent: a new number accepted earlier counts too (here ANOTHER bale is
      // opened). Sending them instead would hold this bale until an admin
      // has decided them, so the way out named is to drop them.
      const unsent = baleEdit.buildPlan(session.rows, { ...session.edits, number: undefined }, []);
      if (unsent.changeCount || session.edits.number) {
        await openNumber(bot, chatId, userId,
          `⚠️ Bale ${mdEscape(session.packageNo)} has changes that are not sent. Drop them first (⬅ Back to card, then ❌ Cancel), then open ✏️ Edit Bale again and type ${mdEscape(way.old)} to ${mdEscape(way.want)}. If they are sent instead, the correction waits until an admin has decided them.`,
          { refused: true });
        return true;
      }
      // The bale the line named must still be there under that number (it may
      // have been renumbered since the line was drawn). A read that fails is
      // not "no such bale": the line stays good and is typed again.
      let stock = null;
      try { stock = await inventoryRepository.getAll(); } catch (e) { logger.warn(`editBaleFlow.otherWay: ${e.message}`); }
      if (!stock) {
        session._otherWay = way;
        sessionStore.set(userId, session);
        await openNumber(bot, chatId, userId, '⚠️ The stock could not be read just now. Type the same line again in a moment.', { refused: true });
        return true;
      }
      if (!stock.some((r) => upper(r.packageNo) === upper(way.old))) {
        await openNumber(bot, chatId, userId,
          `⚠️ Bale ${mdEscape(way.old)} is not on the sheet under that number any more. Look at both bale cards, then start ✏️ Edit Bale again.`,
          { refused: true });
        return true;
      }
      // By the numbers as the sheet stores them, whatever spelling was typed,
      // and the bale the line named when that number lives in two places.
      await resolveBale(bot, chatId, userId, `${way.old} to ${way.want}`, { preferRows: way.rows });
      return true;
    }
  }
  if (session.step === 'yards_typed' || session.step === 'add_typed') {
    const n = baleEdit.parseYards(text);
    if (n == null) {
      await bot.sendMessage(chatId, `⚠️ Enter the yards as a number between 1 and ${baleEdit.MAX_YARDS} (one decimal at most), e.g. 30 or 27.5.`);
      return true;
    }
    if (session.step === 'yards_typed') session.edits.yards[session._row] = n;
    else session.edits.add.push({ yards: n });
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  if (session.step === 'number') {
    // "<this bale> to <new>" here is the new number; a pair naming another bale is not.
    const pair = splitRenumber(text);
    if (pair && !pair.chained) {
      if (isThisBale(session, pair.old)) await acceptNumber(bot, chatId, userId, pair.want);
      else await openNumber(bot, chatId, userId, NOT_DIGITS_TEXT);
      return true;
    }
    await acceptNumber(bot, chatId, userId, text);
    return true;
  }
  if ((session.step === 'card' || session.step === 'photo' || session.step === 'switch') && session.rows) {
    // EDB-2 — "<this bale> to <new>" typed on the card or the photo step.
    const pair = splitRenumber(text);
    if (pair) {
      if (isThisBale(session, pair.old)) {
        // EDB-3 — a newly typed number is judged afresh: a switch that was
        // being prepared (its photos included) is dropped first.
        if (dropSwitch(session)) sessionStore.set(userId, session);
        await acceptNumber(bot, chatId, userId, pair.want);
        return true;
      }
      return false;
    }
    // EDB-3 — a bare number while the switch card is open is not a new number.
    if (session.sw && baleEdit.normaliseNumber(text).ok) {
      await showSwitch(bot, chatId, userId, `To change the number again, type ${mdEscape(session.packageNo)} to ${exampleNumber(session, text)}, or tap ⬅ Back to card.`);
      return true;
    }
    // EDB-4 — the same on the sale correction card, in the same words.
    if (session.mv && baleEdit.normaliseNumber(text).ok) {
      await showSaleMove(bot, chatId, userId, `To change the number again, type ${mdEscape(session.packageNo)} to ${exampleNumber(session, text)}, or tap ⬅ Back to card.`);
      return true;
    }
    // A bare bale number here is not taken as the new number, and not sent
    // on to the bale-card reader either: the screen is drawn again with the way.
    if (baleEdit.normaliseNumber(text).ok) {
      const plan = baleEdit.buildPlan(session.rows, session.edits, session.numberRows);
      const top = `To change the bale number tap ${mdEscape(numberChip(plan))}, or type ${mdEscape(session.packageNo)} to ${exampleNumber(session, text)}.`;
      if (session.step === 'card') await showCard(bot, chatId, userId, '', top);
      else {
        await render(bot, chatId, userId, `${top}\n\n${session.photoPrompt || photoText(session)}`,
          [[{ text: numberChip(plan), callback_data: 'edb:n' }], [{ text: '⬅ Back to card', callback_data: 'edb:card' }]]);
      }
      return true;
    }
  }
  if (session.step === 'field') {
    const v = text.replace(/[\r\n]+/g, ' ').slice(0, 24);
    session.edits.header[session._field] = v;
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  return false;
}

/* ── photo intake ────────────────────────────────────────────────────── */

async function handleFile(bot, chatId, userId, msg) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE || session.step !== 'photo') return false;
  // EDB-3 — while the switch card asks for a bale's picture, the picture is that bale's.
  if (session.sw) return switchPhoto(bot, chatId, userId, msg);
  // EDB-4 — while the correction card is open, the picture is bale W's.
  if (session.mv) return saleMovePhoto(bot, chatId, userId, msg);
  let fileId = ''; let kind = '';
  if (msg.document) {
    if (!/^image\//i.test(String(msg.document.mime_type || ''))) { await bot.sendMessage(chatId, '⚠️ Send a picture of the label (photo or image file).'); return true; }
    fileId = msg.document.file_id; kind = 'document';
  } else if (Array.isArray(msg.photo) && msg.photo.length) {
    fileId = msg.photo[msg.photo.length - 1].file_id; kind = 'photo';
  } else return false;
  session.photoFileId = fileId;
  session.photoKind = kind;
  sessionStore.set(userId, session);
  await showCard(bot, chatId, userId, '📎 Label photo attached.');
  return true;
}

/* ── submit ──────────────────────────────────────────────────────────── */

async function submit(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || !session.rows) return;
  if (session._submitting) return;
  let plan = baleEdit.buildPlan(session.rows, session.edits, session.numberRows);
  if (!plan.changeCount) { await showCard(bot, chatId, userId, 'Nothing changed yet.'); return; }
  if (!session.photoFileId && await photoRequired()) {
    await showCard(bot, chatId, userId, '❗ Attach the label photo first — the picture is the evidence the two approving admins sign against.');
    return;
  }
  const approvalQueueRepository = require('../repositories/approvalQueueRepository');
  let pending;
  try { pending = await approvalQueueRepository.getAllPending(); } catch (e) {
    if (!plan.number) throw e;
    logger.warn(`editBaleFlow.submit: queue read failed — ${e.message}`);
    await showCard(bot, chatId, userId, '⚠️ Could not check the open requests just now. Try again in a minute.');
    return;
  }
  const dup = pending.find((p) => p.actionJSON && p.actionJSON.action === ACTION
    && upper(p.actionJSON.packageNo) === upper(session.packageNo) && upper(p.actionJSON.warehouse) === upper(session.warehouse));
  if (dup) {
    await showCard(bot, chatId, userId, `⚠️ An edit of bale ${mdEscape(session.packageNo)} is already awaiting approval (${mdEscape(require('../services/approvalCards').shortRequestRef(dup.requestId))}). Approve or reject it in 🛂 Approvals first.`);
    return;
  }
  // EDB-3 — a bale named by a waiting switch (or, EDB-4, a waiting sale
  // correction) is frozen: no edit of it is sent.
  const held = baleSwitch.waitingSwitches(pending).find((p) => upper(p.actionJSON.warehouse) === upper(session.warehouse)
    && [p.actionJSON.a, p.actionJSON.b].some((b) => b && baleEdit.numberKey(b.packageNo) === baleEdit.numberKey(session.packageNo)));
  if (held) {
    const kind = baleSwitch._internals.holdWords(held.actionJSON.action).what.replace(/^a /, '');
    await showCard(bot, chatId, userId, `⚠️ Request ${mdEscape(require('../services/approvalCards').shortRequestRef(held.requestId))} (${kind}) is waiting and names bale ${mdEscape(session.packageNo)}. Decide it first.`);
    return;
  }
  // EDB-2 — the number is checked again on a fresh read before it is raised.
  // A new than (with or without a number change) is numbered after the WHOLE
  // bale, its thans in other stores included, read the same way.
  let numberRows = null;
  if (plan.number || plan.adds.length) {
    let all = null;
    try { all = await inventoryRepository.getAll(true); } catch (e) {
      logger.warn(`editBaleFlow.submit: ${e.message}`);
      // A plain edit never waits on this read: its thans keep the card's numbers.
      if (plan.number) {
        await showCard(bot, chatId, userId, '⚠️ Could not read the sheet just now. Try again in a minute.');
        return;
      }
    }
    const sc = all ? scopeFor(session, all) : { numberRows: session.numberRows || [], numberLeft: [] };
    if (plan.number) {
      const problem = baleEdit.numberProblem({
        to: plan.number.to, from: session.packageNo, scopeRows: sc.scope.rows, allRows: all, pending,
        self: { packageNo: session.packageNo, warehouse: session.warehouse },
      });
      if (problem) { await showCard(bot, chatId, userId, `⚠️ ${mdEscape(problem.message)}`); return; }
      session.numberLeft = sc.numberLeft;
    }
    if (plan.number || sc.numberRows.length) numberRows = sc.numberRows;
    session.numberRows = sc.numberRows;
    plan = baleEdit.buildPlan(session.rows, session.edits, sc.numberRows);
  }
  const leftStores = plan.number
    ? [...new Set((session.numberLeft || []).map((r) => String(r.warehouse || '?').trim() || '?'))]
    : [];
  session._submitting = true;
  sessionStore.set(userId, session);
  await render(bot, chatId, userId, '⏳ Sending for approval…', []);

  const h = headerNow(session);
  const aj = {
    action: ACTION,
    packageNo: session.packageNo, warehouse: session.warehouse, arrivalBatch: session.arrivalBatch || '',
    baleKey: session.baleKey, design: h.design, shade: h.shade, indent: h.indent,
    snapshot: session.rows, edits: session.edits,
    ...(numberRows ? { numberRows } : {}),
    ...(leftStores.length ? { numberLeftStores: leftStores } : {}),
    label_file_id: session.photoFileId || '', label_file_kind: session.photoKind || '',
    summary: { before: plan.before, after: plan.after, changeCount: plan.changeCount, soldYardsChanged: plan.soldYardsChanged },
    requestedBy: String(userId),
  };
  const risk = await require('../risk/evaluate').evaluate({ action: ACTION, userId: String(userId) });
  const requestId = require('../utils/idGenerator').requestId();
  try {
    // APG-1 — raised through the gate: a double tap is one request.
    const raised = await require('../services/approvalGate').raise({
      requestId, fresh: true, userId: String(userId), actionJSON: aj,
      riskReason: risk.reason || 'dual_admin_required',
      auditMeta: { packageNo: session.packageNo, changes: baleEdit.describePlan(plan) },
    });
    if (!raised.created) return;
    const approvalCards = require('../services/approvalCards');
    let summary = `✏️ Edit bale ${session.packageNo} · ${h.design || '?'} · ${session.warehouse || '?'} — ${plan.changeCount} change(s): ${baleEdit.describePlan(plan).join('; ')}`;
    // EDB-2 — how far a number change reaches, on the message that carries ✅ Approve.
    if (plan.number) {
      const allNum = [...session.rows, ...(numberRows || [])];
      const nStores = new Set(allNum.map((r) => upper(String(r.warehouse || '').trim())).filter(Boolean)).size;
      summary += ` · every than of the bale: ${allNum.length} rows${nStores > 1 ? ` in ${nStores} stores` : ''}`;
      if (leftStores.length) summary += ` · another bale ${plan.number.from} at ${leftStores.join(', ')} keeps its number`;
    }
    const labelCaption = `📎 Label of bale ${session.packageNo} — the evidence for this edit`;
    const opts = session.photoKind === 'photo' && session.photoFileId
      ? { previewPhoto: session.photoFileId, previewCaption: labelCaption }
      : {};
    // FIX-EDBPHOTO — a label sent as a File carries a DOCUMENT file_id, which
    // the card's photo preview cannot send: before this it reached no admin.
    // It goes to every OTHER admin ahead of the card (the forwarder falls back
    // to the other sender when Telegram refuses the stored kind).
    if (session.photoKind === 'document' && session.photoFileId) {
      await approvalCards.forwardAttachmentsToAdmins(bot, requestId,
        [{ fileId: session.photoFileId, kind: 'document', caption: labelCaption }], String(userId));
    }
    await require('../events/approvalEvents').notifyAdminsApprovalRequest(bot, requestId,
      await approvalCards.resolveUserLabel(userId, bot), summary,
      risk.reason || 'dual_admin_required', String(userId), opts);
    await render(bot, chatId, userId,
      `⏳ *Submitted for approval*\n\nBale *${mdEscape(session.packageNo)}* · ${mdEscape(h.design || '')} · ${mdEscape(session.warehouse || '')}\n${baleEdit.describePlan(plan).map((l) => `• ${mdEscape(l)}`).join('\n')}\nRequest: \`${requestId}\`\n\nA second admin must approve — you cannot approve your own. The sheet changes the moment they do.`,
      [menuRow()]);
    sessionStore.clear(userId);
  } catch (e) {
    logger.error(`editBaleFlow.submit failed: ${e.message}`);
    const s = sessionStore.get(userId);
    if (s) { s._submitting = false; sessionStore.set(userId, s); }
    await showCard(bot, chatId, userId, `⚠️ Could not send: ${mdEscape(e.message)} — tap ✅ Send again.`);
  }
}

/* ── dispatcher ──────────────────────────────────────────────────────── */

async function handleCallback(bot, query) {
  const data = query.data || '';
  if (!data.startsWith('edb:')) return false;
  const rest = data.slice(4);
  if (rest === 'noop') { try { await bot.answerCallbackQuery(query.id); } catch (_) { /* ignore */ } return true; }
  const g = await guardSession(bot, query, SESSION_TYPE, { expiredText: '⏳ The Edit Bale session expired — open ✏️ Edit Bale again.' });
  if (!g) return true;
  const { session, chatId, userId } = g;
  // EDB-4 — an other-way-round line is the answer on screen only until the
  // next tap: any Edit Bale button spends it (the stored session, in place).
  if (session._otherWay) delete session._otherWay;

  // EDB-3 — the switch card's own two buttons act only for the pair the
  // session holds now; any other Edit Bale button first drops a switch that
  // was being prepared and then acts as it always did.
  if (rest.startsWith('sws:')) {
    const parts = rest.slice(4).split(':');
    if (parts.length !== 2) { await bot.sendMessage(chatId, OUT_OF_DATE); return true; }
    await submitSwitch(bot, chatId, userId, parts[0], parts[1]);
    return true;
  }
  if (rest.startsWith('swp:')) {
    const n = rest.slice(4);
    const aj = session.sw && session.sw.aj;
    if (!aj || ![aj.a.packageNo, aj.b.packageNo].some((x) => baleEdit.numberKey(x) === baleEdit.numberKey(n))) {
      await bot.sendMessage(chatId, OUT_OF_DATE);
      return true;
    }
    session.sw.ask = baleEdit.numberKey(n) === baleEdit.numberKey(aj.a.packageNo) ? aj.a.packageNo : aj.b.packageNo;
    session.sw.rev = nextRev();
    sessionStore.set(userId, session);
    await showSwitch(bot, chatId, userId);
    return true;
  }
  // EDB-4 — the correction card's two buttons, in the same way.
  if (rest.startsWith('mvs:')) {
    const parts = rest.slice(4).split(':');
    if (parts.length !== 2) { await bot.sendMessage(chatId, MV_OUT_OF_DATE); return true; }
    await submitSaleMove(bot, chatId, userId, parts[0], parts[1]);
    return true;
  }
  if (rest === 'mvp') {
    if (!session.mv) { await bot.sendMessage(chatId, MV_OUT_OF_DATE); return true; }
    // The held photo stays until a new one arrives.
    session.mv.ask = session.mv.aj.a.packageNo;
    session.mv.rev = nextRev();
    sessionStore.set(userId, session);
    await showSaleMove(bot, chatId, userId);
    return true;
  }
  if (dropSwitch(session)) sessionStore.set(userId, session);

  if (rest === 'cancel') {
    sessionStore.clear(userId);
    await require('../utils/telegramUI').editOrSend(bot, chatId, session.flowMessageId, '❌ Edit Bale cancelled. Nothing was changed.',
      { reply_markup: { inline_keyboard: [menuRow()] } });
    return true;
  }
  if (rest === 'back') { await start(bot, chatId, userId, session.flowMessageId); return true; }
  if (rest === 'card') { await showCard(bot, chatId, userId); return true; }
  if (rest.startsWith('g:')) {
    const idx = parseInt(rest.slice(2), 10);
    const rowIdx = (session._groups || [])[idx];
    if (!rowIdx) return true;
    const all = await inventoryRepository.getAll();
    const rows = all.filter((r) => rowIdx.includes(r.rowIndex));
    if (rows.length) await loadBale(bot, chatId, userId, rows);
    return true;
  }
  if (rest.startsWith('t:')) { await openThan(bot, chatId, userId, parseInt(rest.slice(2), 10)); return true; }
  if (rest.startsWith('y:')) {
    const [ri, yd] = rest.slice(2).split(':');
    const n = baleEdit.parseYards(yd);
    if (n != null) session.edits.yards[ri] = n;
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  if (rest.startsWith('yk:')) { delete session.edits.yards[rest.slice(3)]; sessionStore.set(userId, session); await showCard(bot, chatId, userId); return true; }
  if (rest.startsWith('yo:')) {
    session.step = 'yards_typed'; session._row = parseInt(rest.slice(3), 10); sessionStore.set(userId, session);
    await render(bot, chatId, userId, `✏️ Type the yards for than #${(session.rows.find((r) => r.rowIndex === session._row) || {}).thanNo || '?'} (a number, e.g. 30):`, [[{ text: '⬅ Back to card', callback_data: 'edb:card' }]]);
    return true;
  }
  if (rest === 'add') { await openAdd(bot, chatId, userId); return true; }
  if (rest.startsWith('ay:')) {
    const n = baleEdit.parseYards(rest.slice(3));
    if (n != null) session.edits.add.push({ yards: n });
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  if (rest === 'ao') {
    session.step = 'add_typed'; sessionStore.set(userId, session);
    await render(bot, chatId, userId, '✏️ Type the yards of the extra piece (a number, e.g. 30):', [[{ text: '⬅ Back to card', callback_data: 'edb:card' }]]);
    return true;
  }
  if (rest.startsWith('ar:')) {
    const i = parseInt(rest.slice(3), 10);
    if (Number.isInteger(i)) session.edits.add.splice(i, 1);
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  if (rest.startsWith('f:')) { await openField(bot, chatId, userId, rest.slice(2)); return true; }
  if (rest.startsWith('fs:')) {
    if (session._field === 'shade') session.edits.header.shade = rest.slice(3);
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  if (rest === 'fk') {
    if (session._field) delete session.edits.header[session._field];
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  if (rest === 'photo') {
    session.step = 'photo'; session.photoPrompt = photoText(session); sessionStore.set(userId, session);
    await render(bot, chatId, userId, session.photoPrompt,
      [[{ text: '⬅ Back to card', callback_data: 'edb:card' }]]);
    return true;
  }
  if (rest === 'n') { await openNumber(bot, chatId, userId); return true; }
  if (rest === 'nk') {
    delete session.edits.number;
    session.numberRows = []; session.numberLeft = [];
    sessionStore.set(userId, session);
    await showCard(bot, chatId, userId);
    return true;
  }
  if (rest === 'send') { await submit(bot, chatId, userId); return true; }
  return true;
}

module.exports = { SESSION_TYPE, ACTION, start, handleCallback, handleText, handleFile, _internals: { yardChips, splitRenumber, sameBale, dropSwitch, formsLine } };
