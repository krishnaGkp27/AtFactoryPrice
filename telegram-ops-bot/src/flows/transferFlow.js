'use strict';

/**
 * src/flows/transferFlow.js — WAREHOUSE TRANSFER (TRF-2..TRF-6).
 *
 * 5-tap creator wizard + one-tap counterparty cards. The request rides an
 * ApprovalQueue row (see transferService); bales sit `in_transit` at the
 * destination (visible, not sellable) until the receiver confirms.
 *
 * TRF-8: any ACTIVE user may CREATE a request (owner, 23-Jul-2026) — the
 * dispatcher/receiver chain plus the admin creation brief stay the control.
 *
 *   Wizard (any active user): source → design → shade → qty → destination →
 *                   confirm (auto-picked dispatcher/receiver) → Send.
 *                   Person pickers appear only when a warehouse has >1
 *                   assigned active user.
 *   Dispatcher DM:  ✅ Accept & dispatch → bale picker → review →
 *                   📸 MANDATORY load photo/PDF → dispatch applies.
 *   Receiver DM:    ✅ Received → 📸 MANDATORY receipt photo/PDF →
 *                   receipt applies (stock goes live at the destination).
 *   Declines/rejects revert the bales to the source — no admin cancel.
 *
 * TRF-6: the dispatch/receive photo is a GATE, not an afterthought — nothing
 * moves and nobody is notified until the file arrives. The photo prompt is
 * always sent as a FRESH message (bottom of the chat) so the required next
 * step is unambiguous. There is no Skip; legacy Skip buttons answer with
 * "photos are now required".
 *
 * Callback namespace `trf:*` (wizard callbacks need the session; the
 * acc/dec/rcv/rej action callbacks are session-FREE, keyed by requestId):
 *   trf:wh:<i> · trf:dg:<i> · trf:sh:<i> · trf:qty:<n> · trf:dest:<i>
 *   trf:dgpg:<n>                 PGN-1 a page of the design list
 *   trf:dp:<i> · trf:rc:<i>      dispatcher / receiver pickers
 *   trf:send · trf:back · trf:cancel · trf:list
 *   trf:pl:go                    typed-preload review → continue (TRF-8b)
 *   trf:acc:<id> · trf:dec:<id> · trf:rcv:<id> · trf:rej:<id>
 *   trf:lcard:<id>               TRF-19 open a card FROM the 📋 list
 *                                (⬅ Back returns to the list)
 *   trf:nn:<id>                  receiver "not now" on the photo gate
 *   trf:vd:d|r:<id>              TRF-9 view attached dispatch/receipt file
 *   trf:bnx:<id>                 NAV-2 ⬅ Back — closes the breakdown peek
 *   trf:bn:<id>                  TRF-11 bale numbers popup (trf:bl:* is the
 *                                dispatch bale PICKER — do not reuse)
 *   trf:vw:<id>:<b|t|n>:<tok|->  TRF-26 the admin's view switch of a load in
 *                                complete bales and loose thans (session-free)
 *   trf:dd:<iso> · trf:dm:<ym> · trf:dq   TRF-16 departure-date picker
 *                                (the date the goods PHYSICALLY left the
 *                                store — owner, 03-Aug)
 */

const sessionStore = require('../utils/sessionStore');
const { makeRenderer, chunk, rowsFor, trackAux, disposeAux, mdEscape } = require('../utils/flowKit');
const inventoryRepository = require('../repositories/inventoryRepository');
const usersRepository = require('../repositories/usersRepository');
const designCategoriesRepository = require('../repositories/designCategoriesRepository');
const transferService = require('../services/transferService');
const saleDocReconcile = require('../services/saleDocReconcile');
const { baleGroupKey } = require('../utils/inventoryPickers');
const driveBackup = require('../services/vision/driveBackup');
const telegramFiles = require('../utils/telegramFiles');
const auth = require('../middlewares/auth');
const transferRow = require('../services/transferRow');
const config = require('../config');
const logger = require('../utils/logger');
const dateCalendar = require('../utils/dateCalendar');
const fmtDate = require('../utils/formatDate');
const { isNotModified } = require('../utils/telegramUI');
// MIX-1 — a bale with no shade reads "Mixed"; its lookups treat the empty
// cell and the stand-ins as one shade.
const { isNoShade, sameShade, shadeWord, shadeLabel } = require('../utils/shadeWords');
// PGN-1 — a list of chips is paged, never cut.
const listPager = require('../utils/listPager');
// APX-4b — human-readable transfer refs (TR-20260724-003 → "24Jul·03");
// display-only, callbacks and sheet rows keep the full id.
const { shortTransferRef } = require('../services/approvalCards');
// TRF-25 — what a transfer is for, for whom and by when: the lines every
// card and notice prints, and who may pick, name and read a customer.
const transferPurpose = require('../services/transferPurpose');
const transferAudience = require('../services/transferAudience');
// TRF-26 — complete bales (B) and loose thans (t): the counts and words of an
// order that carries loose thans. A transfer without them reads as before.
const transferUnits = require('../services/transferUnits');

// Accepted upload types for the dispatch / receive load photo (image or PDF).
const DOC_MIMES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
const BALE_PREVIEW_MAX = 8;
// TRF-19 — rows on the 📋 Transfers screen; the rest are counted, never
// silently dropped.
const LIST_MAX = 15;

const SESSION_TYPE = 'transfer_flow';
const QTY_CHIPS = [1, 2, 5, 10];
// PGN-1 — design chips on one page of the tile (the old cap, so a store that
// fitted is drawn exactly as before).
const DESIGNS_PER_PAGE = 30;
// TRF-25 — the tile takes several designs and shades in one request, every
// quantity up to 20 by tap, and asks what the transfer is for, for whom and
// by when. Settings TRANSFER_PURPOSE_STEPS = 0 puts the tile back exactly as
// it was (the constants above are that tile's).
const QTY_CHIPS_EVERY = 20;
const QTY_CHIPS_ROUND = [25, 30, 40, 50, 75, 100];
const LINES_MAX = 40;
const PEEK_LINES_MAX = 8;

const render = makeRenderer({ requireSession: true });
// WH-R1 — the removed-warehouse mark (required at call time).
const whReg = () => require('../services/warehouseRegistry');

const { cancelRow, backAndCancelRow: navRow } = rowsFor('trf');

/* ── data helpers ──────────────────────────────────────────────────────── */

async function availableInventory() {
  const all = await inventoryRepository.getAll();
  return all.filter((r) => r.status === 'available');
}

/**
 * Active users assigned to `warehouse`; falls back to ALL active
 * employees/managers when none is assigned (spec §2 People).
 */
async function candidatesFor(warehouse) {
  const all = await usersRepository.getAll();
  const active = all.filter((u) => String(u.status || 'active').trim().toLowerCase() === 'active');
  const w = String(warehouse).trim().toLowerCase();
  const assigned = active.filter((u) => (u.warehouses || []).some((x) => String(x).trim().toLowerCase() === w));
  if (assigned.length) return assigned;
  return active.filter((u) => ['employee', 'manager'].includes(String(u.role || '').toLowerCase()));
}

/* ── TRF-25: the wizard's switch and its cart ──────────────────────────── */

// A test pins the wizard as it was (false) or as it is (true); null = the
// Settings sheet decides.
const purposeSteps = {
  forced: null,
  force(v) { this.forced = v === null || v === undefined ? null : !!v; },
};

/**
 * Settings TRANSFER_PURPOSE_STEPS (default 1): the wizard of TRF-25. Read
 * ONCE, when a wizard starts, and kept on its session (`pSteps`), so a cell
 * changed half-way never mixes the two wizards in one request.
 */
async function purposeStepsOn() {
  if (purposeSteps.forced !== null) return purposeSteps.forced;
  try {
    const v = (await require('../repositories/settingsRepository').getAll()).TRANSFER_PURPOSE_STEPS;
    if (v === undefined || v === null || String(v).trim() === '') return true;
    return !['0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
  } catch (_) { return true; }
}

// TRF-26 — a test pins the B + t screens on (true) or off (false); null = the
// Settings sheet decides. The harness pins false so every older test keeps
// running the screens it was written for.
const looseThans = {
  forced: null,
  force(v) { this.forced = v === null || v === undefined ? null : !!v; },
};

/**
 * TRF-26 — Settings TRANSFER_LOOSE_THANS: may an order ask for complete bales
 * AND loose thans? Read ONCE when a wizard starts (with the purpose steps:
 * the B + t screens live in the TRF-25 wizard, so `bt = this && pSteps`).
 * Blank or an unreadable sheet = the in-code default, which stays 0 until the
 * warehouse person's picker exists (spec 5h): no loose order before that.
 */
async function looseThansOn() {
  if (looseThans.forced !== null) return looseThans.forced;
  const settingsRepository = require('../repositories/settingsRepository');
  const dflt = !['0', 'false', 'no', 'off', ''].includes(String(settingsRepository.DEFAULTS.TRANSFER_LOOSE_THANS ?? '').trim().toLowerCase());
  try {
    const v = (await settingsRepository.getAll()).TRANSFER_LOOSE_THANS;
    if (v === undefined || v === null || String(v).trim() === '') return dflt;
    return !['0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
  } catch (_) { return dflt; }
}

/** TRF-26 — the one rule of every door: B + t screens only inside the TRF-25 wizard. */
async function btFor(pSteps) {
  return !!pSteps && await looseThansOn();
}

// The ➕ New customer door lives with ➕ Add Contact in the controller, which
// hands it in at load (decision 1). Without it a customer who is not listed
// is named later.
const doors = { newCustomer: null };
function setNewCustomerDoor(fn) { doors.newCustomer = typeof fn === 'function' ? fn : null; }

const cartLines = (session) => (Array.isArray(session.lines) ? session.lines : []);
const cartTotal = (session) => cartLines(session).reduce((n, l) => n + (l.qty || 0), 0);
// TRF-26 — a typed line that names an opened bale pins it too (`looseFrom`).
const pinsBales = (l) => (Array.isArray(l.bales) && l.bales.length > 0) || (Array.isArray(l.looseFrom) && l.looseFrom.length > 0);
/** True while the tile is adding goods to a request that already holds some. */
const addingMore = (session) => !!session.pSteps && !session.cartOrigin && cartLines(session).length > 0;

/** Bales this request already holds of one design (and one shade, when given). */
function heldQty(session, design, shade) {
  return cartLines(session)
    .filter((l) => l.design === design && (shade === undefined || sameShade(l.shade, shade)))
    .reduce((n, l) => n + (l.qty || 0), 0);
}

/**
 * TRF-26 — complete bales AND loose thans this request already holds of one
 * design (and shade). A line the cart door still has to ask about is not held.
 * @returns {{bales:number, thans:number}}
 */
function heldCounts(session, design, shade) {
  const out = { bales: 0, thans: 0 };
  for (const l of cartLines(session)) {
    if (l._ask || l.design !== design || (shade !== undefined && !sameShade(l.shade, shade))) continue;
    out.bales += l.qty || 0;
    out.thans += l.thans || 0;
  }
  return out;
}

/** TRF-26 — does this request (or any card's lines) carry loose thans? */
const linesCarryLoose = (lines) => (lines || []).some((l) => (parseInt(l && l.thans, 10) || 0) > 0);

/**
 * TRF-26 — the quantity of one line as a card prints it: `×3` (today's
 * words) unless the request carries loose thans, then `· 2B + 6t` / `· 1B`.
 */
function lineQty(l, loose) {
  if (!loose) return `×${l.qty}`;
  return `· ${transferUnits.qtyText(transferUnits.lineCounts(l), { empty: '0B' })}`;
}

/** TRF-26 — `3 bale(s)` (today's words), or `4B + 19t` when the cart carries loose thans. */
function cartQtyText(session) {
  const lines = cartLines(session);
  if (!linesCarryLoose(lines)) return `${cartTotal(session)} bale(s)`;
  return transferUnits.qtyText(transferUnits.requestCounts({ lines }), { empty: '0B' });
}

/** The chips of the quantity step: every number up to 20 below the stock, then the round ones. */
function qtyChipValues(avail) {
  const out = [];
  for (let n = 1; n <= QTY_CHIPS_EVERY && n < avail; n += 1) out.push(n);
  for (const n of QTY_CHIPS_ROUND) if (n < avail) out.push(n);
  return out;
}

/**
 * Add bales to the request. The same design and shade joins its line; a line
 * that pins typed bale numbers is never merged into.
 */
function addToCart(session, design, shade, qty, thans = 0, shadeName = '') {
  const lines = cartLines(session).slice();
  const at = lines.findIndex((l) => l.design === design && sameShade(l.shade, shade) && !pinsBales(l) && !l._ask);
  // TRF-26 — loose thans and the colour name ride the line; the keys are
  // written only when set, so a bales-only line is the line it always was.
  const extra = (base) => {
    const out = { ...base };
    if (thans > 0) out.thans = (base.thans || 0) + thans;
    if (shadeName && !out.shadeName) out.shadeName = shadeName;
    return out;
  };
  if (at >= 0) lines[at] = extra({ ...lines[at], qty: lines[at].qty + qty });
  else lines.push(extra({ design, shade, qty }));
  session.lines = lines;
  session._adds = [...(session._adds || []), thans > 0 ? { design, shade, qty, thans } : { design, shade, qty }];
}

/** Take the quantity added last out again. @returns the add that was undone, or null */
function undoLastAdd(session) {
  const adds = (session._adds || []).slice();
  const last = adds.pop() || null;
  session._adds = adds;
  if (!last) return null;
  const lines = cartLines(session).slice();
  const at = lines.findIndex((l) => l.design === last.design && sameShade(l.shade, last.shade) && !pinsBales(l));
  if (at >= 0) {
    const left = lines[at].qty - last.qty;
    // TRF-26 — the loose thans of that add come out too; a line left with
    // neither bales nor thans goes.
    const leftT = (lines[at].thans || 0) - (last.thans || 0);
    if (left > 0 || leftT > 0) {
      const next = { ...lines[at], qty: Math.max(0, left) };
      if (leftT > 0) next.thans = leftT; else delete next.thans;
      lines[at] = next;
    } else lines.splice(at, 1);
    session.lines = lines;
  }
  return last;
}

/** Take one whole line out (and what was added to it out of the undo history). */
function removeLine(session, i) {
  const lines = cartLines(session).slice();
  if (!(i >= 0 && i < lines.length)) return null;
  const [gone] = lines.splice(i, 1);
  session.lines = lines;
  session._adds = (session._adds || []).filter((a) => !(a.design === gone.design && sameShade(a.shade, gone.shade)));
  return gone;
}

/** The request so far, under the head of a picker: "🛒 In this transfer · 3 bale(s)". */
function cartPeek(session) {
  const lines = cartLines(session);
  if (!lines.length) return '';
  const out = [`🛒 In this transfer · ${cartQtyText(session)}`];
  // Printed outside any bold: a design code or a shade name with a Markdown
  // character must not make Telegram refuse the picker.
  // TRF-26 — with loose thans in the cart, each line says its B + t.
  const loose = linesCarryLoose(lines);
  lines.slice(0, PEEK_LINES_MAX).forEach((l) => out.push(loose
    ? ` • ${transferPurpose.md(l.design)} · ${transferPurpose.md(transferUnits.shadeText(l))} ${lineQty(l, true)}`
    : ` • ${transferPurpose.md(l.design)} · ${transferPurpose.md(shadeLabel(l.shade))} ×${l.qty}`));
  if (lines.length > PEEK_LINES_MAX) out.push(` …and ${lines.length - PEEK_LINES_MAX} more line(s)`);
  return out.join('\n');
}

// TRF-25 — steps 7 and 8 ("Who is it for?", the expected date) live in their
// own module and use this flow's renderer, rows and cards.
const transferPurposeSteps = require('./transferPurposeSteps');
const purposeUi = transferPurposeSteps.create({
  render, navRow, cancelRow, doors,
  openNewCustomer: (...a) => openNewCustomerDoor(...a),
  headOf: (draft) => headOf(draft),
  showConfirm: (...a) => showConfirm(...a),
  backToGoods: (...a) => backToGoods(...a),
});

// TRF-25 — what can still be done after Send (name the customer, move the
// date) is session-free and lives in its own module too.
const factsUi = require('./transferFactsActions').create({
  showInfo: (...a) => showInfo(...a),
  headOf: (aj) => headOf(aj),
  nameMap: (...a) => nameMap(...a),
});

/* ── wizard screens ────────────────────────────────────────────────────── */

async function showSource(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const inv = await availableInventory();
  const whs = [...new Set(inv.map((r) => r.warehouse).filter(Boolean))].sort();
  if (whs.length < 2) {
    sessionStore.clear(userId);
    await bot.sendMessage(chatId, '🚚 Transfers need at least two warehouses with stock.');
    return;
  }
  session._whs = whs; session.step = 'source'; sessionStore.set(userId, session);
  // WH-R1 — a removed store keeps its stock to send out: listed, marked.
  const removedWh = await whReg().removedSet('lenient');
  const rows = chunk(whs.map((w, i) => ({ text: `📦 ${w}${whReg().markIn(removedWh, w)}`, callback_data: `trf:wh:${i}` })), 2);
  rows.push(cancelRow());
  rows.push([{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]);
  await render(bot, chatId, userId, '🚚 *Transfer Stock*\n\nFrom which warehouse?', rows);
}

/* ── TRF-26: the order screens in complete bales + loose thans ─────────── */

/**
 * The catalogue colour names of one design, `{ shade → name }`, kept on the
 * session so a screen reads them once (D10: the name is stored on the line).
 */
async function shadeNamesOf(session, design) {
  const cache = session._names || {};
  const k = String(design || '').toUpperCase();
  if (!cache[k]) {
    const m = await require('../services/approvalCards').shadeNamesFor(design);
    cache[k] = Object.fromEntries(m instanceof Map ? [...m.entries()].map(([a, b]) => [String(a), String(b || '')]) : []);
    session._names = cache;
  }
  return cache[k];
}

/** `Gray` for shade `3` (or `03` against an entry `3`); '' when the catalogue names none. */
function nameOfShade(names, shade) {
  const s = String(shade == null ? '' : shade).trim();
  if (!s || isNoShade(s)) return '';
  if (names[s]) return names[s];
  const n = Number(s);
  return Number.isFinite(n) && names[String(n)] ? names[String(n)] : '';
}

/** A shade chip / heading: `3 - Gray`, `3`, or `Mixed` for a bale with no shade. */
function shadeChipText(shade, name) {
  if (isNoShade(shade)) return shadeWord('');
  return require('../utils/shadeButtons').formatShadeRef(shade, name) || shadeWord(shade);
}

/** What is still free to order: the store's holding less what this request already holds. */
function freeOf(holding, held) {
  return { bales: Math.max(0, holding.bales - held.bales), thans: Math.max(0, holding.thans - held.thans) };
}

async function showDesignsBt(bot, chatId, userId, opts = {}) {
  const session = sessionStore.get(userId);
  // Review B4 — the cart door that left nothing says why above the list.
  const note = opts.note || '';
  const all = await inventoryRepository.getAll();
  // TRF-26 — a chip reads the store's holding as complete bales + loose
  // thans (`9031-C · Cashmere (3B + 19t)`); what the request already holds
  // is taken off each kind.
  const designs = transferUnits.designHoldings(all, session.from)
    .map((d) => ({ design: d.design, free: freeOf(d, heldCounts(session, d.design)) }))
    .filter((d) => d.free.bales + d.free.thans > 0)
    .sort((a, b) => b.free.bales - a.free.bales || b.free.thans - a.free.thans || String(a.design).localeCompare(String(b.design)));
  const adding = addingMore(session);
  if (!designs.length) {
    session.step = 'design'; sessionStore.set(userId, session);
    await render(bot, chatId, userId, `${note}${adding
      ? `⚠️ Everything available in ${transferPurpose.bold(session.from)} is already in this transfer.`
      : `⚠️ No available stock in ${transferPurpose.bold(session.from)}.`}`, [navRow()]);
    return;
  }
  const pg = listPager.paginate(designs, session._dgPage, DESIGNS_PER_PAGE);
  session._dgPage = pg.page;
  session._designs = designs.map((d) => d.design); session.step = 'design'; sessionStore.set(userId, session);
  let catMap = new Map();
  try { catMap = await designCategoriesRepository.getMap(); } catch { /* bare chips */ }
  const rows = chunk(pg.items.map((d, i) => {
    const cat = catMap.get(designCategoriesRepository.normalizeDesign(d.design)) || '';
    return { text: `${d.design}${cat ? ` · ${cat}` : ''} (${transferUnits.qtyText(d.free)})`, callback_data: `trf:dg:${pg.start + i}` };
  }), 2);
  const nav = listPager.navRow(pg, (n) => `trf:dgpg:${n}`);
  if (nav.length) rows.push(nav);
  rows.push(pg.pages > 1 ? navRow(adding ? '⬅ Back to the goods' : '⬅ Back to warehouses') : navRow());
  await render(bot, chatId, userId,
    `${note}🚚 ${transferPurpose.bold(`Transfer from ${session.from}`)}${adding ? `\n${cartPeek(session)}` : ''}\n\nPick a design:${listPager.pageSuffix(pg, '\n\n')}`, rows);
}

async function showShadesBt(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const all = await inventoryRepository.getAll();
  const names = await shadeNamesOf(session, session.design);
  const adding = addingMore(session);
  const shades = transferUnits.shadeHoldings(all, session.from, session.design)
    .map((s) => ({ shade: s.shade, free: freeOf(s, heldCounts(session, session.design, s.shade)) }))
    .filter((s) => s.free.bales + s.free.thans > 0)
    .sort((a, b) => b.free.bales - a.free.bales || b.free.thans - a.free.thans);
  if (adding && !shades.length) {
    session._dgPage = 0; sessionStore.set(userId, session);
    await showDesignsBt(bot, chatId, userId);
    return;
  }
  session._shades = shades.map((s) => s.shade);
  if (shades.length === 1 && shades[0].shade === '') {
    // MIX-1 — one option, and it is "no shade": the step is passed.
    session.shade = ''; session._shadeSkipped = true; sessionStore.set(userId, session);
    await showQty(bot, chatId, userId);
    return;
  }
  session._shadeSkipped = false;
  session.step = 'shade'; sessionStore.set(userId, session);
  const rows = chunk(shades.map((s, i) => ({
    text: chipWithFigure(shadeChipText(s.shade, nameOfShade(names, s.shade)), ` (${transferUnits.qtyText(s.free)})`, 60),
    callback_data: `trf:sh:${i}`,
  })), 2);
  if (adding) rows.push([{ text: '🎨 Another design', callback_data: 'trf:another' }]);
  rows.push(navRow());
  await render(bot, chatId, userId, `🚚 ${transferPurpose.bold(session.design)} — pick a shade:${adding ? `\n${cartPeek(session)}` : ''}`, rows);
}

/**
 * TRF-26 (review, B5) — a chip of at most `max` characters that always keeps
 * its figure: a long name is cut (with `…`), never the figure after it.
 */
function chipWithFigure(name, figure, max) {
  const chars = Array.from(String(name));
  const room = max - Array.from(figure).length;
  if (chars.length <= room) return `${name}${figure}`;
  return `${chars.slice(0, Math.max(1, room - 1)).join('').trimEnd()}…${figure}`;
}

/** `1 of these bales also holds other shades: it travels whole.` and the no-number note. */
function holdingNotes(h, free) {
  const out = [];
  const mixed = free.bales > 0 ? h.complete.filter((c) => c.mixed).length : 0;
  if (mixed === 1) out.push('ℹ️ 1 of these bales also holds other shades: it travels whole.');
  else if (mixed > 1) out.push(`ℹ️ ${mixed} of these bales also hold other shades: they travel whole.`);
  if (h.unnumbered === 1) out.push('ℹ️ 1 than without a bale number is not offered.');
  else if (h.unnumbered > 1) out.push(`ℹ️ ${h.unnumbered} thans without a bale number are not offered.`);
  return out;
}

/** The chips of one kind: `[0B] [1B] … [2B]` / `[0t] [1t] … [All 6t]`, the choice ticked ✓. */
function kindChips(kind, max, chosen) {
  const unit = kind === 'b' ? 'B' : 't';
  const values = [0, ...qtyChipValues(max), max];
  return values.map((n) => {
    const label = n === max && kind === 't' ? `All ${n}t` : `${n}${unit}`;
    return { text: `${label}${n > 0 && n === chosen ? ' ✓' : ''}`, callback_data: `trf:q${kind}:${n}` };
  });
}

/**
 * TRF-26 — spec 3.1: the quantity screen of a shade. Both kinds held: a bale
 * row and a than row to choose from, ➕ Add to transfer once something is
 * chosen. One kind only: that row alone, and a chip adds the line at once.
 * `✅ Everything` adds all of it in one tap. Inside the cart door (`_askAt`)
 * the choice REPLACES the asked line.
 */
async function showQtyBt(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const all = await inventoryRepository.getAll();
  const names = await shadeNamesOf(session, session.design);
  const h = transferUnits.holdingOf(all, session.from, session.design, session.shade);
  const held = heldCounts(session, session.design, session.shade);
  const free = freeOf(h.counts, held);
  const key = `${session.design}|${session.shade}`;
  if (session._qFor !== key) { session._qFor = key; session._qb = 0; session._qt = 0; }
  session._qb = Math.min(session._qb || 0, free.bales);
  session._qt = Math.min(session._qt || 0, free.thans);
  session._qFree = free;
  session._qName = nameOfShade(names, session.shade);
  session.step = 'qty'; sessionStore.set(userId, session);
  const asking = Number.isInteger(session._askAt);
  const back = asking ? cancelRow() : navRow();
  const title = `🚚 ${transferPurpose.bold(`${session.design} · ${shadeChipText(session.shade, session._qName)}`)}`;
  if (asking && free.bales + free.thans <= 0) {
    // Review B4 — the cart door's asked line went while the question was on
    // screen: it is left out and named, and the door goes on (never a dead
    // end that says "pick another shade" with nothing to pick from).
    await dropAskedLine(bot, chatId, userId, session, h);
    return;
  }
  if (free.bales + free.thans <= 0) {
    await render(bot, chatId, userId,
      held.bales + held.thans && h.counts.bales + h.counts.thans
        ? `⚠️ All of ${transferPurpose.bold(`${session.design} · ${shadeChipText(session.shade, session._qName)}`)} in ${transferPurpose.md(session.from)} is already in this transfer.\n\n${transferPurpose.italic('Pick another shade or design.')}`
        : `⚠️ ${transferPurpose.bold(`${session.design} · ${shadeChipText(session.shade, session._qName)}`)} is no longer available in ${transferPurpose.md(session.from)}.\n\n${transferPurpose.italic('Pick another shade or design.')}`,
      [back]);
    return;
  }
  const both = free.bales > 0 && free.thans > 0;
  const text = [];
  if (asking) {
    const l = cartLines(session)[session._askAt] || {};
    // The sentence names what the screen offers: both kinds, or the one the store holds.
    const what = both ? 'bales and thans' : (free.bales > 0 ? 'how many bales' : 'how many thans');
    text.push(`The cart asked for ${l.qty} package${l.qty === 1 ? '' : 's'}: choose ${what}.`);
    // The cart was counted on one container; the figures below are the whole
    // store's. What that container holds is read on every draw, as they are.
    if (l._inView) {
      const inContainer = transferUnits.holdingOf(containerView(all, l._inView), session.from, session.design, session.shade,
        { roster: transferUnits.rosterOf(all) }).counts;
      text.push(inViewNote(l._inView, inContainer));
    }
    text.push('');
  }
  // Review B5 — three true figures once the request holds some of the shade:
  // what the store holds, what is already in this transfer, what is still free.
  if (held.bales + held.thans > 0) {
    text.push(title, `${transferPurpose.md(session.from)} holds ${transferUnits.qtyText(h.counts, { empty: '0B' })}`,
      `Already in this transfer: ${transferUnits.qtyText(held)}`, `Still free: ${transferUnits.qtyText(free)}`);
  } else {
    text.push(title, `${transferPurpose.md(session.from)} holds ${transferUnits.qtyText(free)}`);
  }
  if (both) {
    const chosen = { bales: session._qb, thans: session._qt };
    text.push(`Chosen: ${chosen.bales + chosen.thans ? transferUnits.qtyText(chosen) : '0B + 0t'}`);
  }
  text.push(...holdingNotes(h, free).map(transferPurpose.md));
  const rows = [[{ text: `✅ Everything · ${transferUnits.qtyText(free)}`, callback_data: 'trf:qe' }]];
  if (both) {
    rows.push(...chunk(kindChips('b', free.bales, session._qb), 7));
    rows.push(...chunk(kindChips('t', free.thans, session._qt), 7));
    if (session._qb + session._qt > 0) rows.push([{ text: '➕ Add to transfer', callback_data: 'trf:qa' }]);
  } else {
    // One kind: a chip adds the line at once (fewest taps); `Everything`
    // already stands for all of it.
    const kind = free.bales > 0 ? 'b' : 't';
    const max = kind === 'b' ? free.bales : free.thans;
    const unit = kind === 'b' ? 'B' : 't';
    rows.push(...chunk(qtyChipValues(max).map((n) => ({ text: `${n}${unit}`, callback_data: `trf:qty${kind}:${n}` })), 7));
  }
  rows.push(back);
  await render(bot, chatId, userId, text.join('\n'), rows);
}

/**
 * TRF-26 — the quantity chosen on the 3.1 screen joins the request (or, in
 * the cart door, replaces the line it asked about), then the next screen.
 */
async function takeQtyBt(bot, chatId, userId, session, bales, thans) {
  const free = session._qFree || { bales: 0, thans: 0 };
  if (session.step !== 'qty' || !session.design || session.shade === undefined) return;
  if (!(bales >= 0 && thans >= 0 && bales + thans > 0 && bales <= free.bales && thans <= free.thans)) return;
  // Review B4 — the figures on screen may be old (the stock sold while the
  // question waited): checked on a fresh read; when the choice no longer
  // fits, the screen is drawn again from what is there (an asked cart line
  // that holds nothing any more is then left out and named).
  const fresh = freeOf(transferUnits.holdingOf(await inventoryRepository.getAll(), session.from, session.design, session.shade).counts,
    heldCounts(session, session.design, session.shade));
  if (bales > fresh.bales || thans > fresh.thans) { await showQtyBt(bot, chatId, userId); return; }
  const name = session._qName || '';
  if (Number.isInteger(session._askAt)) {
    // The cart door: the choice REPLACES the asked line, never merged.
    const lines = cartLines(session).slice();
    const line = { design: session.design, shade: session.shade, qty: bales };
    if (thans > 0) line.thans = thans;
    if (name) line.shadeName = name;
    lines[session._askAt] = line;
    session.lines = lines;
    delete session._askAt;
    delete session.design; delete session.shade; delete session._qFor;
    sessionStore.set(userId, session);
    await nextCartAsk(bot, chatId, userId);
    return;
  }
  addToCart(session, session.design, session.shade, bales, thans, name);
  delete session.shade; delete session.qty; delete session._qFor;
  sessionStore.set(userId, session);
  await showDest(bot, chatId, userId);
}

/**
 * TRF-26 (the Supply Request cart) — the one line that tells a person why an
 * asked line's figures are not the ones the cart showed: the cart was
 * filtered to a container, a transfer is read on the whole store.
 * @param {string} container the filter's label
 * @param {{bales:number, thans:number}} counts what that container holds of the line now
 */
function inViewNote(container, counts) {
  const holds = transferUnits.qtyText({ bales: (counts && counts.bales) || 0, thans: (counts && counts.thans) || 0 });
  return `🚢 The cart was filtered to ${transferPurpose.md(container)}, which holds ${holds || 'none'} of this shade. A transfer takes from the whole store.`;
}

/** TRF-26 — the cart door: the next line it must ask about, else the destination. */
async function nextCartAsk(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const at = cartLines(session).findIndex((l) => l._ask);
  if (at < 0) { await showDest(bot, chatId, userId); return; }
  const l = cartLines(session)[at];
  session._askAt = at;
  session.design = l.design;
  session.shade = l.shade;
  sessionStore.set(userId, session);
  await showQtyBt(bot, chatId, userId);
}

/**
 * TRF-26 (review, B4) — what the cart door left out, in words: lines the
 * store no longer holds, and lines whose only rows there carry no bale number
 * (not offered by a transfer, spec 5j). '' when nothing was left out.
 */
function cartLeftOutNote(session) {
  const gone = (session.bt && session._cartDropped) || [];
  const bare = (session.bt && session._cartNoNumber) || [];
  const out = [];
  if (gone.length) out.push(`⚠️ Not in ${transferPurpose.md(session.from)} any more, left out: ${gone.map(transferPurpose.md).join(', ')}`);
  for (const b of bare) out.push(`⚠️ ${transferPurpose.md(b)} has only thans without a bale number in ${transferPurpose.md(session.from)}: a transfer does not offer them, left out`);
  return out.length ? `${out.join('\n')}\n\n` : '';
}

/**
 * TRF-26 (review, B4) — the asked cart line holds nothing any more: it is
 * taken out of the request and named, then the next asked line, the
 * destination, or (nothing of the cart left) the design list with the reason.
 */
async function dropAskedLine(bot, chatId, userId, session, h) {
  const lines = cartLines(session).slice();
  const [l] = lines.splice(session._askAt, 1);
  const label = `${l.design} · ${transferUnits.shadeText(l)}`;
  if (h && h.unnumbered > 0) session._cartNoNumber = [...(session._cartNoNumber || []), label];
  else session._cartDropped = [...(session._cartDropped || []), label];
  session.lines = lines;
  delete session._askAt; delete session.design; delete session.shade; delete session._qFor;
  if (!lines.length) {
    delete session.cartOrigin;
    session._dgPage = 0;
    sessionStore.set(userId, session);
    await showDesignsBt(bot, chatId, userId, { note: cartLeftOutNote(session) });
    return;
  }
  sessionStore.set(userId, session);
  await nextCartAsk(bot, chatId, userId);
}

async function showDesigns(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (session.bt) { await showDesignsBt(bot, chatId, userId); return; }
  const inv = await availableInventory();
  const agg = new Map();
  for (const r of inv) {
    if (r.warehouse !== session.from) continue;
    if (!agg.has(r.design)) agg.set(r.design, new Set());
    agg.get(r.design).add(r.packageNo);
  }
  // TRF-25 — adding to a request: the number beside a design is what is
  // still FREE, and a design this request already holds in full is not offered.
  const adding = addingMore(session);
  const designs = [...agg.entries()]
    .map(([design, pkgs]) => ({ design, bales: pkgs.size - (adding ? heldQty(session, design) : 0) }))
    .filter((d) => d.bales > 0)
    .sort((a, b) => b.bales - a.bales);
  if (!designs.length) {
    if (adding) {
      session.step = 'design'; sessionStore.set(userId, session);
      await render(bot, chatId, userId, `⚠️ Every bale available in *${session.from}* is already in this transfer.`, [navRow()]);
      return;
    }
    // Back matters here — the user should be able to pick a different source.
    await render(bot, chatId, userId, `⚠️ No available stock in *${session.from}*.`, [navRow()]);
    return;
  }
  // PGN-1 — the session keeps the WHOLE list; one page is drawn, and a chip
  // carries its absolute index so a tap means the same on any page.
  const pg = listPager.paginate(designs, session._dgPage, DESIGNS_PER_PAGE);
  session._dgPage = pg.page;
  session._designs = designs.map((d) => d.design); session.step = 'design'; sessionStore.set(userId, session);
  // DCAT-1: chips carry the category label ("80045 · Senator (12 bls)").
  let catMap = new Map();
  try { catMap = await designCategoriesRepository.getMap(); } catch { /* bare chips */ }
  const rows = chunk(pg.items.map((d, i) => {
    const cat = catMap.get(designCategoriesRepository.normalizeDesign(d.design)) || '';
    return { text: `${d.design}${cat ? ` · ${cat}` : ''} (${d.bales} bls)`, callback_data: `trf:dg:${pg.start + i}` };
  }), 2);
  const nav = listPager.navRow(pg, (n) => `trf:dgpg:${n}`);
  if (nav.length) rows.push(nav);
  // Two "Back"s on a paged list: the step-back one names where it goes.
  rows.push(pg.pages > 1 ? navRow(adding ? '⬅ Back to the goods' : '⬅ Back to warehouses') : navRow());
  await render(bot, chatId, userId,
    `🚚 *Transfer from ${session.from}*${adding ? `\n${cartPeek(session)}` : ''}\n\nPick a design:${listPager.pageSuffix(pg, '\n\n')}`, rows);
}

async function showShades(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (session.bt) { await showShadesBt(bot, chatId, userId); return; }
  const inv = await availableInventory();
  const agg = new Map();
  for (const r of inv) {
    if (r.warehouse !== session.from || r.design !== session.design) continue;
    // MIX-1 — a bale with no shade groups under the cell itself (''), never a
    // stand-in, so the lookups and the stored line see what the sheet holds.
    const sh = isNoShade(r.shade) ? '' : r.shade;
    if (!agg.has(sh)) agg.set(sh, new Set());
    agg.get(sh).add(r.packageNo);
  }
  // TRF-25 — adding to a request: the number beside a shade is what is still
  // FREE; a shade this request already holds in full is not offered, and a
  // design with nothing left to add opens the design list.
  const adding = addingMore(session);
  const shades = [...agg.entries()]
    .map(([shade, pkgs]) => ({ shade, bales: pkgs.size - (adding ? heldQty(session, session.design, shade) : 0) }))
    .filter((s) => s.bales > 0)
    .sort((a, b) => b.bales - a.bales);
  if (adding && !shades.length) {
    session._dgPage = 0; sessionStore.set(userId, session);
    await showDesigns(bot, chatId, userId);
    return;
  }
  session._shades = shades.map((s) => s.shade);
  if (shades.length === 1 && shades[0].shade === '') {
    // MIX-1 — one option, and it is "no shade": nothing to choose, so the
    // step is passed (BUSINESS_RULES §2: navigation, not selection). ⬅ Back
    // from the quantity screen then returns to the designs.
    session.shade = ''; session._shadeSkipped = true; sessionStore.set(userId, session);
    await showQty(bot, chatId, userId);
    return;
  }
  session._shadeSkipped = false;
  session.step = 'shade'; sessionStore.set(userId, session);
  const rows = chunk(shades.map((s, i) => ({ text: `${shadeWord(s.shade)} (${s.bales} bls)`, callback_data: `trf:sh:${i}` })), 2);
  if (adding) rows.push([{ text: '🎨 Another design', callback_data: 'trf:another' }]);
  rows.push(navRow());
  await render(bot, chatId, userId, `🚚 *${session.design}* — pick a shade:${adding ? `\n${cartPeek(session)}` : ''}`, rows);
}

/**
 * TRF-25 — ➕ Add more goods: the shades of the design just picked, as the
 * Supply Request does. A design with one shade or none has nothing more to
 * choose from, so it opens the design list.
 */
async function showAddMore(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const inv = await availableInventory();
  const shades = new Set();
  for (const r of inv) {
    if (r.warehouse === session.from && r.design === session.design) shades.add(isNoShade(r.shade) ? '' : r.shade);
  }
  if (!session.design || shades.size < 2) {
    session._dgPage = 0; sessionStore.set(userId, session);
    await showDesigns(bot, chatId, userId);
    return;
  }
  await showShades(bot, chatId, userId);
}

/** TRF-25 — 🗑 Remove a line: one tap takes a line out and returns to the goods. */
async function showRemove(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  session.step = 'remove'; sessionStore.set(userId, session);
  // TRF-26 — with loose thans in the cart each line says its B + t.
  const loose = linesCarryLoose(cartLines(session));
  const rows = cartLines(session).map((l, i) => [{
    text: (loose ? `${l.design} · ${transferUnits.shadeText(l)} ${lineQty(l, true)}` : `${l.design} · ${shadeLabel(l.shade)} ×${l.qty}`).slice(0, 60),
    callback_data: `trf:rm:${i}`,
  }]);
  rows.push([{ text: '⬅ Back', callback_data: 'trf:back' }]);
  await render(bot, chatId, userId,
    `🚚 *Transfer from ${session.from}* · ${cartQtyText(session)}\n\n🗑 Tap the line to remove:`, rows);
}

async function showQty(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (session.bt) { await showQtyBt(bot, chatId, userId); return; }
  const inv = await availableInventory();
  const stock = transferService.availableBales(inv, session.from, session.design, session.shade).length;
  // TRF-25 — what this request already holds of the same design and shade is
  // taken off the number shown: a request never asks for more than the stock.
  const held = session.pSteps ? heldQty(session, session.design, session.shade) : 0;
  const avail = Math.max(0, stock - held);
  session.availBales = avail; session.step = 'qty'; sessionStore.set(userId, session);
  if (avail <= 0) {
    // Stock raced to zero between the shade tap and this screen — an
    // "All 0" chip would look tappable but the handler ignores it.
    await render(bot, chatId, userId,
      held && stock
        ? `⚠️ All ${stock} bale(s) of *${session.design} · ${shadeWord(session.shade)}* in ${session.from} are already in this transfer.\n\n_Pick another shade or design._`
        : `⚠️ *${session.design} · ${shadeWord(session.shade)}* is no longer available in ${session.from}.\n\n_Pick another shade or design._`,
      [navRow()]);
    return;
  }
  if (session.pSteps) {
    // Every number up to 20 by tap, then the round ones, then all of it.
    const rows = chunk(qtyChipValues(avail).map((n) => ({ text: String(n), callback_data: `trf:qty:${n}` })), 5);
    rows.push([{ text: `All ${avail}`, callback_data: `trf:qty:${avail}` }]);
    rows.push(navRow());
    await render(bot, chatId, userId,
      `🚚 *${session.design} · ${shadeWord(session.shade)}*\n`
      + (held
        ? `${avail} bale(s) still free in ${session.from} · ${held} already in this transfer.\n\nHow many more bales?`
        : `${avail} bale(s) available in ${session.from}.\n\nHow many bales to transfer?`), rows);
    return;
  }
  const chips = QTY_CHIPS.filter((n) => n < avail).map((n) => ({ text: String(n), callback_data: `trf:qty:${n}` }));
  chips.push({ text: `All ${avail}`, callback_data: `trf:qty:${avail}` });
  const rows = chunk(chips, 4);
  rows.push(navRow());
  await render(bot, chatId, userId,
    `🚚 *${session.design} · ${shadeWord(session.shade)}*\n${avail} bale(s) available in ${session.from}.\n\nHow many bales to transfer?`, rows);
}

async function showDest(bot, chatId, userId, { note = '' } = {}) {
  const session = sessionStore.get(userId);
  // Destinations = warehouses with stock ∪ warehouses users are assigned
  // to — so a freshly-opened (empty) warehouse can still receive goods.
  const inv = await availableInventory();
  const users = await usersRepository.getAll();
  const set = new Set(inv.map((r) => r.warehouse).filter(Boolean));
  for (const u of users) for (const w of (u.warehouses || [])) if (w) set.add(w);
  // WH-R1 — a removed warehouse is never offered as a destination.
  const dests = await whReg().pickable([...set].sort().filter((w) => w !== session.from));
  if (!dests.length) {
    await render(bot, chatId, userId, `${note}⚠️ No destination warehouse found. Assign users to the target warehouse first.`,
      [session.cartOrigin ? cancelRow() : navRow()]);
    return;
  }
  // Wizard mode carries design/shade/qty — normalize to the lines shape the
  // service expects (cart handoffs arrive with session.lines already set).
  // TRF-25 — the tile keeps its own cart in session.lines; nothing to build.
  if (session.design && !session.pSteps) {
    session.lines = [{ design: session.design, shade: session.shade, qty: session.qty }];
  }
  session._dests = dests; session.step = 'dest'; sessionStore.set(userId, session);
  const rows = chunk(dests.map((w, i) => ({ text: `🏭 ${w}`, callback_data: `trf:dest:${i}` })), 2);
  if (session.pSteps && !session.cartOrigin) {
    // TRF-25 step 5 — the goods so far, and where to. A destination tap
    // continues, so a one-line request costs no extra tap.
    const lines = cartLines(session);
    const more = [];
    if (lines.length < LINES_MAX) more.push({ text: '➕ Add more goods', callback_data: 'trf:more' });
    if (lines.length >= 2) more.push({ text: '🗑 Remove a line', callback_data: 'trf:rm' });
    if (more.length) rows.push(more);
    rows.push(navRow());
    // One request stays one Telegram message: at the cap it says so.
    const full = lines.length >= LINES_MAX ? `\n_This request holds ${LINES_MAX} lines, the most one request takes. Send it, then raise another for the rest._` : '';
    await render(bot, chatId, userId,
      `${note}🚚 *Transfer from ${session.from}* · ${cartQtyText(session)}\n\n${linesBlock(lines)}${full}\n\nTo which warehouse?`, rows);
    return;
  }
  // Cart handoffs have no wizard steps to go back to — change the cart instead.
  rows.push(session.cartOrigin ? cancelRow() : navRow());
  // Cart handoffs already showed the full line list on the Transfer Cart
  // card just above — don't repeat it. Wizard-started transfers have no such
  // card, so they keep the inline line summary as their only reference.
  if (session.cartOrigin) {
    // TRF-26 — a cart line the store no longer holds was left out: named here.
    const leftOut = cartLeftOutNote(session);
    await render(bot, chatId, userId, `${note}${leftOut}🚚 *${session.from}* → to which warehouse?`, rows);
  } else {
    const summary = (session.lines || []).map((l) => `${l.qty}× ${l.design}/${shadeWord(l.shade)}`).join(' + ');
    await render(bot, chatId, userId, `${note}🚚 *${summary}*\nFrom *${session.from}*\n\nTo which warehouse?`, rows);
  }
}

/** After destination: resolve people (auto-pick singles) then confirm. */
async function resolvePeople(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session.dispatcher) {
    const cands = await candidatesFor(session.from);
    if (!cands.length) { await render(bot, chatId, userId, `⚠️ No active users found for *${session.from}*. Add one first.`, [navRow()]); return; }
    if (cands.length === 1) { session.dispatcher = cands[0]; sessionStore.set(userId, session); }
    else { await showPersonPicker(bot, chatId, userId, 'dispatcher', cands); return; }
  }
  if (!session.receiver) {
    const cands = await candidatesFor(session.to);
    if (!cands.length) { await render(bot, chatId, userId, `⚠️ No active users found for *${session.to}*. Add one first.`, [navRow()]); return; }
    if (cands.length === 1) { session.receiver = cands[0]; sessionStore.set(userId, session); }
    else { await showPersonPicker(bot, chatId, userId, 'receiver', cands); return; }
  }
  // TRF-25 — the people are known: ask what the transfer is for (step 7),
  // unless that is already answered.
  if (session.pSteps && !transferPurpose.hasFacts(session)) {
    await purposeUi.showWhoFor(bot, chatId, userId);
    return;
  }
  await showConfirm(bot, chatId, userId);
}

/**
 * TRF-25 (decision 1) — ➕ New customer. The wizard's card comes down and the
 * ➕ Add Contact door opens with this transfer held inside its session; the
 * transfer returns on a fresh card at "Who is it for?" (Back, Cancel) or at
 * the date (Submit).
 */
async function openNewCustomerDoor(bot, query, session) {
  const chatId = query.message.chat.id;
  const userId = String(query.from.id);
  // A second tap of the same button while the door is opening opens nothing:
  // the mark is set before the first wait. It is a moment, never a lock: a
  // mark older than a few seconds is ignored.
  if (session._doorOpening && Date.now() - session._doorOpening < DOOR_OPENING_MS) return;
  const mid = session.flowMessageId;
  session.step = 'who';
  session.flowMessageId = null;
  session._doorOpening = Date.now();
  sessionStore.set(userId, session);
  if (mid) await bot.deleteMessage(chatId, mid).catch(() => {});
  let opened = false;
  try { opened = await doors.newCustomer(bot, chatId, userId); } catch (e) {
    logger.warn(`transferFlow: the new-customer door did not open for ${userId}: ${e.message}`);
  }
  // No door opened (the session was replaced meanwhile, or the door failed):
  // the transfer is still here, at its customers.
  const live = sessionStore.get(userId);
  if (!opened && live && live.type === SESSION_TYPE) {
    delete live._doorOpening;
    sessionStore.set(userId, live);
    await purposeUi.showWhoFor(bot, chatId, userId);
  }
}

const DOOR_OPENING_MS = 5000;

/** True while the ➕ Add Contact door is open with a transfer held inside it. */
function heldInDoor(session) {
  return !!(session && session.type === 'add_customer_flow' && session.held && session.held.flow === SESSION_TYPE);
}

/** The live transfer wizard of this person (back from the door: its opening mark is taken off), or null. */
function liveWizard(userId) {
  const session = sessionStore.get(userId);
  if (!(session && session.type === SESSION_TYPE && session.pSteps)) return null;
  if (session._doorOpening) { delete session._doorOpening; sessionStore.set(userId, session); }
  return session;
}

/** TRF-25 — the door was left without submitting: the transfer is at "Who is it for?" again. */
async function resumeWhoFor(bot, chatId, userId) {
  if (!liveWizard(userId)) return false;
  await purposeUi.showWhoFor(bot, chatId, userId);
  return true;
}

/** TRF-25 — the door refused a name that already exists and the person chose 📨 Name later. */
async function resumeNameLater(bot, chatId, userId) {
  const session = liveWizard(userId);
  if (!session) return false;
  transferPurposeSteps.setFacts(session, { purpose: { code: transferPurpose.CUSTOMER } });
  sessionStore.set(userId, session);
  await purposeUi.showDate(bot, chatId, userId);
  return true;
}

/**
 * TRF-25 — the door's Submit: the transfer carries on at the date. It stores
 * the id of the customer's own request and the name as it was entered there,
 * marked as waiting. It stores no customer: the approval writes one.
 */
async function resumeAfterNewCustomer(bot, chatId, userId, { name, requestId } = {}) {
  const session = liveWizard(userId);
  if (!session) return false;
  const shown = String(name || '').replace(/\s+/g, ' ').trim().slice(0, transferPurpose.NAME_MAX);
  if (!shown || !requestId) { await purposeUi.showWhoFor(bot, chatId, userId); return true; }
  transferPurposeSteps.setFacts(session, {
    purpose: { code: transferPurpose.CUSTOMER },
    customerPending: { name: shown, state: 'waiting' },
    customerRequestId: String(requestId),
  });
  // Kept for the rest of this wizard, whatever is picked or gone back over:
  // step 7 says the request is with the admins and offers to carry on with it.
  session._sentCustomer = { name: shown, requestId: String(requestId) };
  sessionStore.set(userId, session);
  await purposeUi.showDate(bot, chatId, userId);
  return true;
}

/** TRF-25 — ⬅ Back to goods from step 7: the people are asked again, as ⬅ Back from the confirm card does. */
async function backToGoods(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  session.dispatcher = null; session.receiver = null;
  sessionStore.set(userId, session);
  await showDest(bot, chatId, userId);
}

async function showPersonPicker(bot, chatId, userId, role, cands) {
  const session = sessionStore.get(userId);
  const list = cands.slice(0, 12);
  session._people = list.map((u) => ({ user_id: u.user_id, name: u.name }));
  session.step = role; sessionStore.set(userId, session);
  const pfx = role === 'dispatcher' ? 'trf:dp' : 'trf:rc';
  const wh = role === 'dispatcher' ? session.from : session.to;
  const rows = chunk(list.map((u, i) => ({ text: `👤 ${u.name}`, callback_data: `${pfx}:${i}` })), 2);
  rows.push(navRow());
  await render(bot, chatId, userId,
    `🚚 Who ${role === 'dispatcher' ? `dispatches from *${wh}*` : `receives at *${wh}*`}?`, rows);
}

async function showConfirm(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  session.step = 'confirm';
  // TRF-20 — the identity of THIS send is minted when the card is drawn, so
  // every tap of it (a retry, a double delivery) means the same transfer.
  if (!session.idemKey) session.idemKey = require('crypto').randomUUID();
  sessionStore.set(userId, session);
  const items = (session.lines || []).map((l) => {
    const nums = Array.isArray(l.bales) && l.bales.length ? ` (${l.bales.join(', ')})` : '';
    return `  🧵 ${l.design} · ${shadeLabel(l.shade)} · ×${l.qty} bls${nums}`;
  }).join('\n');
  const total = (session.lines || []).reduce((s, l) => s + l.qty, 0);
  if (session.pSteps) {
    // TRF-25 step 9 — the goods as every later card prints them, then what
    // the transfer is for, for whom and by when.
    const facts = transferPurpose.lines(session);
    const rows = [[{ text: '✅ Send', callback_data: 'trf:send' }]];
    if (!transferPurpose.isForCustomer(session)) {
      rows.push([{
        text: transferPurpose.isDay(session.expectedOn) ? '📅 Change needed-by date' : '📅 Add needed-by date',
        callback_data: 'trf:u:dt',
      }]);
    }
    rows.push(navRow());
    await render(bot, chatId, userId,
      `🚚 *Confirm transfer* · ${cartQtyText(session)}\n\n${linesBlock(session.lines)}\n\n`
      + `${transferPurpose.bold(session.from)} → ${transferPurpose.bold(session.to)}\n`
      + (facts.length ? `${facts.join('\n')}\n` : '')
      + `Dispatcher: ${transferPurpose.bold(session.dispatcher.name)}\nReceiver: ${transferPurpose.bold(session.receiver.name)}\n\n`
      // Review B5 — an order with loose thans is goods, not bales.
      + transferPurpose.italic(`This sends an ORDER — ${session.dispatcher.name} logs the actual ${linesCarryLoose(session.lines) ? 'goods' : 'bales'} when dispatching; nothing is locked until then.`),
      rows);
    return;
  }
  await render(bot, chatId, userId,
    `🚚 *Confirm transfer* — ${total} bale(s)\n\n${items}\n\n`
    + `*${session.from}* → *${session.to}*\n`
    + `Dispatcher: *${session.dispatcher.name}*\nReceiver: *${session.receiver.name}*\n\n`
    + `_This sends an ORDER — ${session.dispatcher.name} logs the actual bales when dispatching; nothing is locked until then._`,
    [[{ text: '✅ Send', callback_data: 'trf:send' }], session.cartOrigin ? cancelRow() : navRow()]);
}

async function submit(bot, chatId, userId, { force = false, second = false } = {}) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) return;
  // TRF-INT2 — double-tapped Send must not create two live transfer orders.
  if (session._submitting) return;
  // TRF-25 — only the confirm card sends, and only once the wizard knows what
  // the transfer is for: a Send button left on an earlier card sends nothing.
  if (session.pSteps && (session.step !== 'confirm' || !transferPurpose.hasFacts(session))) return;
  session._submitting = true;
  sessionStore.set(userId, session);
  try {
    const created = await transferService.createTransferRequest({
      from: session.from, to: session.to, lines: session.lines, requestedBy: userId,
      dispatcher: session.dispatcher.user_id, receiver: session.receiver.user_id,
      idemKey: session.idemKey, force: force && auth.isAdmin(userId),
      // A Send that follows one whose answer was an error: the service then
      // looks for this card's own transfer among closed rows as well.
      retry: !!session._sendTried,
      // TRF-25 — what the transfer is for, for whom and by when; and an
      // employee's marked second order for ANOTHER customer (the service
      // decides whether it may go, over every open order of those goods).
      ...(session.pSteps ? { ...transferPurpose.fieldsFrom(session), second: !!second } : {}),
      // TRF-26 — raised with B + t on: the row is marked, so the warehouse
      // person's picker knows it may load loose thans.
      ...(session.bt ? { unitMode: 'bt' } : {}),
    });
    // An answer came back: whatever it says, it is no longer unclear.
    if (session._sendUnclear) { delete session._sendUnclear; sessionStore.set(userId, session); }
    if (created.duplicate) {
      // TRF-20 D1 — the same load is already open: show it, do not add to it.
      session._submitting = false;
      sessionStore.set(userId, session);
      await showDuplicateBlock(bot, chatId, userId, created.duplicate, created);
      return;
    }
    if (created.destinationRemoved) {
      // WH-R1 — the destination was removed while the card was open. Nothing
      // was sent; the next card is a new send.
      session._submitting = false;
      delete session.to;
      delete session.idemKey;
      sessionStore.set(userId, session);
      await showDest(bot, chatId, userId, { note: `⚠️ Nothing was sent: ${whReg().mdName(created.destinationRemoved)} was removed. Pick another warehouse.\n\n` });
      return;
    }
    if (created.expectedInvalid) {
      // TRF-25 — the needed-by day cannot be stored: it passed while the card
      // was open (midnight in Lagos), lies too far ahead, or a transfer for a
      // customer has none. Nothing was sent. The day is asked again, and the
      // card that follows is a new send.
      const missing = created.expectedInvalid === 'missing';
      session._submitting = false;
      delete session.idemKey;
      if (!missing) delete session.expectedOn;
      if (!transferPurpose.isForCustomer(session)) session._dateFrom = 'confirm';
      sessionStore.set(userId, session);
      await purposeUi.showDate(bot, chatId, userId, missing
        ? '⚠️ Nothing was sent: a transfer for a customer needs its day. Pick it.'
        : '⚠️ Nothing was sent: that day cannot be picked any more. Pick again.');
      return;
    }
    const { requestId, aj } = created;
    if (created.existing && created.closedStatus) {
      // The card's own transfer went out on an earlier tap and was closed
      // since (declined, most likely): it is shown, and nothing is sent again.
      const gone = closedSinceCard(requestId, aj, created.closedStatus);
      await render(bot, chatId, userId, gone.text, gone.rows);
      sessionStore.clear(userId);
      return;
    }
    if (created.existing) {
      // TRF-20 — a retry of a send that already landed: the dispatcher and the
      // admins were told the first time; say so and stop, no second round.
      if (session.pSteps) {
        // TRF-25 — the row is this card's own (its identity): an earlier tap
        // wrote it. If that tap stopped before everyone was told (the write
        // landed and then answered with an error), they are told now.
        await announce(bot, userId, requestId, aj, session);
        const again = await sentReceipt(userId, requestId, aj, session, { already: true });
        await render(bot, chatId, userId, again.text, again.rows);
        sessionStore.clear(userId);
        return;
      }
      await render(bot, chatId, userId,
        `✅ *Transfer ${shortTransferRef(requestId)} was already sent*\n${headOf(aj)}\n${linesBlock(aj.lines)}\n\n⏳ Waiting for *${session.dispatcher.name}* to dispatch.`,
        [[{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]]);
      sessionStore.clear(userId);
      return;
    }
    if (session.pSteps) {
      await announce(bot, userId, requestId, aj, session);
    } else {
      // Dispatcher card (best-effort DM).
      try {
        // TRF-19 — the card says whose move it is from the first send, not
        // only when it is re-opened from a queue. The map is built for the
        // READER (the dispatcher): labelling the requester "you" here would
        // tell them THEY raised a transfer somebody else raised.
        const submitNames = await nameMap([userId, session.dispatcher.user_id, session.receiver.user_id]);
        const card = dispatcherCard(requestId, aj, session.receiver.name,
          waitingLine({ actionJSON: aj, user: userId, createdAt: new Date().toISOString() }, submitNames));
        await bot.sendMessage(session.dispatcher.user_id, card.text,
          { parse_mode: 'Markdown', reply_markup: card.kb });
      } catch (e) { logger.warn(`transferFlow: dispatcher DM failed: ${e.message}`); }
      // TRF-8 — brief the admins at creation (creator excluded): now that any
      // active user can raise a transfer, admins see the pending request the
      // moment it enters the ApprovalQueue. Deliberately the flow's own short
      // card (View details expander) and NOT approvalEvents' generic
      // approve:/reject: card — transfer_stock has no executeApprovedAction
      // branch and its lifecycle rides the trf:* dispatcher/receiver chain
      // (a generic reject after dispatch would strand in-transit bales; see
      // services/approvalReminder.js). The creator gets no approve buttons.
      const marked = !aj.duplicateOf ? '' : ` · ⧉ sent anyway, duplicate of ${shortTransferRef(aj.duplicateOf)}`;
      await notifyAdmins(bot, requestId, aj, `requested ⏳ — awaiting dispatch${marked}`, userId);
    }
    // Render the receipt BEFORE clearing — the renderer is session-guarded.
    if (session.pSteps) {
      const receipt = await sentReceipt(userId, requestId, aj, session);
      await render(bot, chatId, userId, receipt.text, receipt.rows);
      sessionStore.clear(userId);
      return;
    }
    await render(bot, chatId, userId,
      `✅ *Transfer ${shortTransferRef(requestId)} sent*\n${headOf(aj)}\n${linesBlock(aj.lines)}\n\n⏳ Waiting for *${session.dispatcher.name}* to dispatch.`,
      [[{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]]);
    sessionStore.clear(userId);
  } catch (e) {
    logger.error(`transferFlow: submit failed: ${e.message}`);
    // Failed — re-arm Send so the user can retry. The next Send is marked as
    // a retry: the write may have landed before the error.
    const s = sessionStore.get(userId);
    if (s) { s._submitting = false; s._sendTried = true; sessionStore.set(userId, s); }
    if (session.pSteps && s) {
      // TRF-25 — the error may have come AFTER the write landed, so the card
      // does not say that nothing was sent. 🔄 Try again is the SAME send
      // (its identity is kept): a transfer that did go out is found, never
      // doubled, and whoever was not told yet is told then. Until the answer
      // is known nothing else on this request can be tapped.
      s._sendUnclear = { force: !!force, second: !!second };
      sessionStore.set(userId, s);
      await showSendUnclear(bot, chatId, userId, e.message);
      return;
    }
    await render(bot, chatId, userId, `⚠️ Could not create the transfer: ${e.message}`,
      [session.cartOrigin ? cancelRow() : navRow()]);
  }
}

/**
 * TRF-25 — who is told when a transfer goes out: the dispatcher (the card to
 * act on), the admins (the notice), and the receiving store when it is for a
 * customer. Each step is marked on the session as it is done, so a Send that
 * is tried again after an error tells only those who were not told yet.
 */
async function announce(bot, userId, requestId, aj, session) {
  const told = session._told || {};
  const mark = (k) => { told[k] = true; session._told = told; sessionStore.set(userId, session); };
  if (!told.dispatcher) {
    // Dispatcher card (best-effort DM).
    try {
      // TRF-19 — the card says whose move it is from the first send. The map
      // is built for the READER (the dispatcher).
      const submitNames = await nameMap([userId, session.dispatcher.user_id, session.receiver.user_id]);
      const card = dispatcherCard(requestId, aj, session.receiver.name,
        waitingLine({ actionJSON: aj, user: userId, createdAt: new Date().toISOString() }, submitNames));
      await bot.sendMessage(session.dispatcher.user_id, card.text,
        { parse_mode: 'Markdown', reply_markup: card.kb });
      // Marked only once it went out: a card Telegram did not take is sent
      // again if this Send is tried again.
      mark('dispatcher');
    } catch (e) { logger.warn(`transferFlow: dispatcher DM failed: ${e.message}`); }
  }
  if (!told.admins) {
    // TRF-8 — brief the admins at creation (creator excluded). A marked
    // order is a SECOND ORDER (an admin's "Send anyway", or an employee's
    // order for another customer).
    const marked = !aj.duplicateOf ? '' : ` · ⧉ second order, same goods as ${shortTransferRef(aj.duplicateOf)}`;
    // Each admin once: an admin an earlier try reached is not told again, and
    // the step is done only when no admin's notice failed.
    const res = await notifyAdmins(bot, requestId, aj, `requested ⏳ — awaiting dispatch${marked}`, userId, { skip: told.adminsReached || [] });
    told.adminsReached = [...(told.adminsReached || []), ...res.reached];
    session._told = told; sessionStore.set(userId, session);
    if (!res.missed.length) mark('admins');
  }
  if (!told.receiver) {
    // The receiving store hears of a transfer for a customer at Send.
    const done = await sendReceiverHeadsUp(bot, { requestId, user: String(userId), status: 'pending', createdAt: new Date().toISOString(), actionJSON: aj }, userId);
    if (done) mark('receiver');
  }
}

/**
 * The card for a Send that is tried again after its own transfer went out
 * and was closed in between: what it was, that it is closed, and that
 * nothing was sent a second time.
 * @param {string} closedStatus the queue status ('rejected', or 'approved' = received)
 * @returns {{text:string, rows:Array}}
 */
function closedSinceCard(requestId, aj, closedStatus) {
  const how = closedStatus === 'approved' ? 'the goods were received' : 'it was declined or sent back';
  const text = [
    `🚚 *Transfer ${shortTransferRef(requestId)} went out, and it is closed now*`,
    headOf(aj), linesBlock(aj.lines), '',
    transferPurpose.italic(`Your earlier tap did send it; since then ${how}. Nothing was sent again. Raise a new request if the goods are still needed.`),
  ].join('\n');
  return { text, rows: [[{ text: '🔍 View details', callback_data: `trf:info:${requestId}` }], [{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]] };
}

/** The card after a Send whose answer is not known: try again (the same send), or cancel. */
async function showSendUnclear(bot, chatId, userId, why) {
  const session = sessionStore.get(userId);
  const kind = (session && session._sendUnclear) || {};
  let again = 'trf:send';
  if (kind.force) again = 'trf:send:force';
  else if (kind.second) again = 'trf:send:second';
  await render(bot, chatId, userId,
    `⚠️ *The transfer may not have been sent*\n${transferPurpose.md(why || 'The answer could not be read.')}\n\n`
    + transferPurpose.italic('Tap 🔄 Try again. It is sent if it did not go, and never twice. Your request is kept as it is.'),
    [[{ text: '🔄 Try again', callback_data: again }], cancelRow()]);
}

/**
 * TRF-25 — the receipt of a Send: the facts under the route, the transfer's
 * own view one tap away, and — while its customer is still to be named — the
 * button for a person who may name, else who will.
 * @returns {Promise<{text:string, rows:Array}>}
 */
async function sentReceipt(userId, requestId, aj, session, { already = false } = {}) {
  const row = { requestId, user: String(userId), status: 'pending', actionJSON: aj };
  const out = [`✅ *Transfer ${shortTransferRef(requestId)} ${already ? 'was already sent' : 'sent'}*`];
  if (aj.duplicateOf) out.push(`⧉ Second order · same goods as ${shortTransferRef(aj.duplicateOf)}`);
  out.push(headOf(aj), ...transferPurpose.linesOf(row), linesBlock(aj.lines), '',
    `⏳ Waiting for ${transferPurpose.bold(session.dispatcher.name)} to dispatch.`);
  const rows = [];
  if (transferPurpose.canBeNamed(aj)) {
    if (await mayNameSafe(row, userId)) {
      rows.push([{ text: '👤 Name the customer', callback_data: `trf:nc:${requestId}` }]);
    } else {
      // The person who raised it may not see this store's customers: say who names.
      let receiverNames = false;
      try { receiverNames = !!aj.receiver && await transferAudience.inOwnArea(aj.receiver, aj.to); } catch (_) { /* an admin names */ }
      out.push(transferPurpose.italic(receiverNames && session.receiver && session.receiver.name
        ? `${session.receiver.name} at ${aj.to} or an admin names the customer.`
        : 'An admin names the customer.'));
    }
  }
  rows.push([{ text: '🔍 View details', callback_data: `trf:info:${requestId}` }]);
  rows.push([{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]);
  return { text: out.join('\n'), rows };
}

/**
 * TRF-20 D1 — the identical load is already open. The card names it, who
 * holds it and for how long, and offers to OPEN it. An admin may still send
 * a second one knowingly ("Send anyway"), which stamps the new row as a
 * duplicate; nobody else can. The user's own confirm card stays reachable
 * through ⬅ Back so nothing typed is lost.
 */
async function showDuplicateBlock(bot, chatId, userId, twin, verdict = {}) {
  const aj = twin.actionJSON || {};
  const names = await nameMap([twin.user, aj.dispatcher, aj.receiver]);
  const ref = shortTransferRef(twin.requestId);
  const session = sessionStore.get(userId);
  if (session && session.pSteps) {
    // TRF-25 §7 — the card says for whom and by when the open order is, and
    // what the reader can do: open it (the people on it and the admins), send
    // a marked second order (an employee whose order is for ANOTHER customer
    // on the list; an admin knowingly), or whom to ask.
    const isAdmin = auth.isAdmin(userId);
    const onIt = isAdmin || transferPurpose.isOnTransfer(twin, userId);
    const sameCustomer = !!session.customerId && !!aj.customerId
      && String(session.customerId).trim().toUpperCase() === String(aj.customerId).trim().toUpperCase();
    const facts = transferPurpose.linesOf(twin, { seesName: onIt || sameCustomer, other: true });
    const rows = [];
    if (onIt) rows.push([{ text: `📋 Open ${ref}`, callback_data: `trf:lcard:${twin.requestId}` }]);
    const mayGo = !isAdmin && !!verdict.secondAllowed && transferPurpose.customerState(session) === 'named';
    if (isAdmin) rows.push([{ text: '⚠️ Send anyway (a second order)', callback_data: 'trf:send:force' }]);
    else if (mayGo) rows.push([{ text: '⧉ Send as a second order', callback_data: 'trf:send:second' }]);
    rows.push([{ text: '⬅ Back', callback_data: 'trf:back:confirm' }, ...cancelRow()]);
    const raiser = String(twin.user || '') === String(userId) ? '' : (names[String(twin.user)] || '');
    const ask = raiser ? `Ask ${raiser} or an admin.` : 'Ask an admin.';
    const twinState = transferPurpose.customerState(aj);
    let tail;
    if (mayGo) tail = `Yours is for ${session.customer}. A second order is marked ⧉ and the admins are told.`;
    else if (isAdmin) tail = 'Sending again would create a second order for the same load. Open the existing one instead.';
    else if (twinState && twinState !== 'named') tail = `Its customer is not named yet. ${ask}`;
    else tail = `Sending again would create a second order for the same load. ${ask}`;
    await render(bot, chatId, userId,
      `⚠️ *This load is already open — ${ref}*\n`
      + `${headOf(aj)}\n${facts.length ? `${facts.join('\n')}\n` : ''}${linesBlock(aj.lines)}\n`
      + `${waitingLine(twin, names)}\n\n`
      + transferPurpose.italic(tail),
      rows);
    return;
  }
  const rows = [[{ text: `📋 Open ${ref}`, callback_data: `trf:lcard:${twin.requestId}` }]];
  if (auth.isAdmin(userId)) rows.push([{ text: '⚠️ Send anyway (a second order)', callback_data: 'trf:send:force' }]);
  rows.push([{ text: '⬅ Back', callback_data: 'trf:back:confirm' }, ...cancelRow()]);
  await render(bot, chatId, userId,
    `⚠️ *This load is already open — \`${ref}\`*\n`
    + `${headOf(aj)}\n${linesBlock(aj.lines)}\n`
    + `${waitingLine(twin, names)}\n\n`
    + '_Sending again would create a second order for the same load. Open the existing one instead._',
    rows);
}

/* ── counterparty actions (session-free, keyed by requestId) ───────────── */

/**
 * TRF-6 — grouped, indented line block (matches the Transfer Cart layout):
 *
 *   🧵 *80045*
 *    • Shade 1 ×1
 *    • Shade 7 ×2
 *
 * Long multi-line transfers were unreadable as a "+"-joined one-liner.
 */
function linesBlock(lines) {
  const byDesign = new Map();
  for (const l of (lines || [])) {
    if (!byDesign.has(l.design)) byDesign.set(l.design, []);
    byDesign.get(l.design).push(l);
  }
  const out = [];
  // TRF-26 — an order that carries loose thans prints every line as B + t
  // (`· 2B + 6t`, `· 1B`) with its colour name; one without keeps `×3`.
  const loose = linesCarryLoose(lines);
  for (const [design, ls] of byDesign) {
    out.push(designHead(design));
    for (const l of ls) {
      // TRF-14 — typed orders pin bale numbers; print them like the
      // dispatched rows do so every card shows WHICH bales were asked for.
      const nums = Array.isArray(l.bales) && l.bales.length ? ` (${l.bales.join(', ')})` : '';
      if (loose) {
        // TRF-26 — an opened bale typed on the line: `📌 8815 (3t)`.
        const from = (Array.isArray(l.looseFrom) ? l.looseFrom : [])
          .map((x) => `${transferPurpose.md(x.packageNo)} (${x.thans}t)`).join(', ');
        out.push(` • ${transferPurpose.md(transferUnits.shadeText(l))} ${lineQty(l, true)}${nums}${from ? ` 📌 ${from}` : ''}`);
        continue;
      }
      out.push(` • ${shadeText(l.shade)} ×${l.qty}${nums}`);
    }
  }
  return out.join('\n');
}

/**
 * DCAT-1 — grouped-block design header with the admin-approved category
 * label ("🧵 *80045* · Senator"); bare when the design is unmapped. Sync
 * snapshot read: server boot warms it and setCategory refreshes it.
 */
function designHead(design) {
  const cat = designCategoriesRepository.categoryOfSync(design);
  const icon = designCategoriesRepository.iconFor(cat);
  // Inside bold nothing is escaped; a code that holds the bold mark itself is printed plain.
  return cat ? `${icon} ${transferPurpose.bold(design)} · ${cat}` : `${icon} ${transferPurpose.bold(design)}`;
}

/**
 * A shade as a card prints it OUTSIDE any bold: a colour name with a Markdown
 * character must not make Telegram refuse the card.
 */
function shadeText(shade) {
  return transferPurpose.md(shadeLabel(shade));
}

/**
 * One Telegram message holds 4,096 characters OF WHAT IT SHOWS (the bold,
 * italic and link marks are not counted), and a photo caption 1,024.
 */
const TG_MAX = 4096;
const CAPTION_MAX = 1024;
/** A list sent in several messages, and a plain copy, keep a margin (raw characters). */
const CARD_MAX = 3900;
const BALES_NOTE_HERE = 'Not every bale number is printed here: 📦 view all lists them.';
const BALES_NOTE_CARD = "Not every bale number is printed here: 📦 view all on the transfer's card lists them.";

/** What Telegram counts of a card: the text as it is shown; the raw text when its marks do not parse. */
function shownLength(text) {
  return transferPurpose.shown(text).text.length;
}

/**
 * TRF-25 — a message that lists bale numbers. A request may hold up to 40
 * lines, and a message past Telegram's limit reaches nobody (the admins'
 * approval card of a large load could not be delivered, so nobody could
 * approve it). Every number is printed while the WHOLE message fits, exactly
 * as before; past that, each list shows the most numbers that still fit (one
 * cap for every list, so a short line stays whole) and how many more, and the
 * card says where the whole list is. A line is never dropped.
 * @param {(o:{cap:number})=>string} build the whole text for that cap; it must have no side effect
 * @param {number} [max] what one message holds (a caption: CAPTION_MAX)
 * @returns {{text:string, cap:number}} the text, and the cap it was built with (Infinity = every number)
 */
function fitBalesAt(build, max = TG_MAX) {
  const fits = (t) => shownLength(t) <= max;
  const whole = build({ cap: Infinity });
  if (fits(whole)) return { text: whole, cap: Infinity };
  let best = { text: build({ cap: 0 }), cap: 0 };
  // Too long even without one bale number (forty lines of very long design
  // codes and shade names): a card nobody receives helps nobody, so the last
  // resort is the card's first lines and a line that says so.
  if (!fits(best.text)) return { text: clipToFit(best.text, max), cap: 0 };
  // The largest cap that fits: double until it does not, then halve the gap.
  let lo = 0;
  let hi = 1;
  for (;;) {
    const t = build({ cap: hi });
    if (!fits(t)) break;
    best = { text: t, cap: hi };
    lo = hi;
    if (hi >= 8192) break; // more numbers than a message has characters: cannot be
    hi *= 2;
  }
  let a = lo + 1;
  let b = hi - 1;
  while (a <= b) {
    const m = Math.floor((a + b) / 2);
    const t = build({ cap: m });
    if (fits(t)) { best = { text: t, cap: m }; a = m + 1; } else b = m - 1;
  }
  return best;
}

const CLIP_NOTE = "\n…\n_This card is too long to show in full. 📦 view all on the transfer's card lists every bale._";

/**
 * Whole lines of a text up to what one message holds, and a closing line
 * that says the rest is not shown. Only for a text that is too long with no
 * bale number in it at all; a card of ordinary width never comes here.
 */
function clipToFit(text, max = TG_MAX) {
  let out = '';
  for (const line of String(text).split('\n')) {
    const next = out ? `${out}\n${line}` : line;
    if (shownLength(`${next}${CLIP_NOTE}`) > max) break;
    out = next;
  }
  // A line is never cut in two. One single line longer than a message: its beginning.
  if (!out) out = transferPurpose.md(transferPurpose.plain(String(text)).slice(0, Math.max(0, max - CLIP_NOTE.length - 8)));
  const clipped = `${out}${CLIP_NOTE}`;
  // A cut between lines can leave a mark open only if a mark ran over a line
  // break: then the lines go out as plain words.
  return transferPurpose.shown(clipped).ok ? clipped : `${transferPurpose.md(transferPurpose.plain(out))}${CLIP_NOTE}`;
}

/** The text of fitBalesAt. */
function fitBales(build, max) {
  return fitBalesAt(build, max).text;
}

/** `801, 802, 803 … (+7)`: a list of bale numbers in a sentence, at most `cap` of them. */
function balesWithin(list, cap = Infinity) {
  const arr = (list || []).map(String);
  if (arr.length <= cap) return arr.join(', ');
  if (cap <= 0) return `${arr.length} bale(s)`;
  return `${arr.slice(0, cap).join(', ')} … (+${arr.length - cap})`;
}

/** The words a forwarded transfer photo opens with; a caption's note follows them. */
function captionLead(kind, requestId) {
  return `📸 ${kind === 'receive' ? 'Receipt' : 'Dispatch'} photo — ${requestId}`;
}

/**
 * The part of a photo caption that lists bale numbers: every number while the
 * WHOLE caption (the words in front of it included) stays within Telegram's
 * 1,024, else the most that fit.
 * @param {string} lead the words the caption opens with (captionLead)
 * @param {(cap:number)=>string} build the note for that cap
 */
function captionBales(lead, build) {
  return fitBales((o) => `${lead}${build(o.cap)}`, CAPTION_MAX).slice(String(lead).length);
}

/** `(801, 802, 803 … +7)`: the numbers of one line, at most `cap` of them. */
function numsWithin(list, cap) {
  if (!list.length) return { text: '', cut: false };
  if (list.length <= cap) return { text: ` (${list.join(', ')})`, cut: false };
  if (cap <= 0) return { text: '', cut: true };
  return { text: ` (${list.slice(0, cap).join(', ')} … +${list.length - cap})`, cut: true };
}

/**
 * Grouped dispatch-outcome block, marking per-line shortfalls.
 * @param {object} [opts]
 * @param {number} [opts.cap] the most bale numbers a line prints (default: all)
 * @param {boolean} [opts.chip] false when the card carries no 📦 view all
 *   button of its own: the note then points at the transfer's card
 */
function dispatchedBlock(aj, opts = {}) {
  const ds = aj.dispatched || [];
  if (!ds.length) return linesBlock(aj.lines);
  // TRF-26 (spec 3.5) — a load received in complete bales and loose thans
  // prints each line in B + t with its complete numbers and its marks.
  if (unitsBt(aj)) return dispatchedBlockBt(aj, opts);
  const cap = opts.cap === undefined ? Infinity : opts.cap;
  const byDesign = new Map();
  for (const d of ds) {
    if (!byDesign.has(d.design)) byDesign.set(d.design, []);
    byDesign.get(d.design).push(d);
  }
  const out = [];
  // TRF-21 — a bale confirmed by an earlier delivery carries a ✅ in the
  // bracket so the card reads which numbers are here and which are not.
  const got = new Set((Array.isArray(aj.receivedBales) ? aj.receivedBales : []).map(String));
  // TRF-22 — a bale in the receipt now with the admins carries 🛂.
  const pend = transferService.pendingReport(aj);
  const rep = new Set(pend ? (pend.bales || []).map(String) : []);
  const mark = (b) => (got.has(String(b)) ? `${b} ✅` : rep.has(String(b)) ? `${b} 🛂` : String(b));
  let cut = false;
  for (const [design, list] of byDesign) {
    out.push(designHead(design));
    for (const d of list) {
      // TRF-12 (owner 01-Aug) — the bale numbers ride each row in brackets;
      // the flat bottom list is gone (the 📦 chip still shows it on tap).
      const nums = numsWithin(Array.isArray(d.bales) ? d.bales.map(mark) : [], cap);
      if (nums.cut) cut = true;
      out.push(d.sent < d.requested
        ? ` • ${shadeText(d.shade)} — ${d.sent}/${d.requested} ⚠️ short${nums.text}`
        : ` • ${shadeText(d.shade)} ×${d.sent}${nums.text}`);
    }
  }
  if (cut) out.push(`_${opts.chip === false ? BALES_NOTE_CARD : BALES_NOTE_HERE}_`);
  return out.join('\n');
}

/* ── TRF-26 — the receipt of a load in complete bales and loose thans ───── */

/**
 * TRF-26 — is this row received in complete bales and loose thans (it was
 * logged the new way, and its order or its load carries loose thans)? A row
 * that carries none keeps today's words on every receipt card (section 6).
 */
function unitsBt(aj) {
  // Review B1 — one rule (transferUnits.loadInBt): loose thans, OR a line
  // loaded beyond its order (option A), is drawn in B + t with its difference.
  return !!aj && Array.isArray(aj.units) && transferUnits.loadInBt(aj);
}

/** TRF-26 — `1B + 6t` of some receipt units (`0B` when there are none). */
function unitQty(aj, units) {
  return transferUnits.qtyText(transferUnits.unitCounts(aj, units), { empty: '0B' });
}

/**
 * TRF-26 — `8801, 8802 + 🧵 Gray · 6 loose` escaped for a Markdown card:
 * complete numbers (at most `cap`) and one label per line of loose thans.
 * Never a token, never a loose than's bale number (D6).
 */
function unitWords(aj, units, cap = Infinity) {
  return transferPurpose.md(transferUnits.unitList(aj, units, cap)) || '—';
}

/**
 * TRF-26 — the same printed number on two lines of one load cannot be ticked
 * apart (the service refuses a part delivery then). A record with no `baleAt`
 * reads `746` and `0746` as one, as the service does.
 */
function unitsRepeat(aj, units) {
  const list = (units || []).map(String);
  const key = !transferUnits.hasBaleAt(aj)
    ? (u) => (transferUnits.isLooseToken(u) ? u : transferUnits.numKey(u)) : (u) => u;
  return new Set(list.map(key)).size !== list.length;
}

/**
 * TRF-26 — the token a receiver / receipt card's view switch carries: the
 * receipt waiting for an admin (`r2`), else how far the receipt has got
 * (`i3x1`: units received, reports made). A card drawn before a delivery was
 * confirmed or a report was made or cancelled is out of date.
 */
function transitTok(aj) {
  const pend = transferService.pendingReport(aj);
  if (pend) return `r${Number(pend.n) || 0}`;
  return `i${transferService.receiptState(aj).received.length}x${transferService.receiptReports(aj).length}`;
}

/**
 * TRF-26 (spec 3.5) — the dispatched lines of a load received in complete
 * bales and loose thans: ` • 3 - Gray · 2B (8801 ✅, 8802) + 6t 🛂`. A
 * complete bale is named by its number with its mark; a line's loose thans
 * are one count with the mark of their unit, never a bale number (D6). A line
 * that differs from its order says so after it, in words.
 */
function dispatchedBlockBt(aj, opts = {}) {
  const ds = aj.dispatched || [];
  const cap = opts.cap === undefined ? Infinity : opts.cap;
  const got = new Set((Array.isArray(aj.receivedBales) ? aj.receivedBales : []).map(String));
  const pend = transferService.pendingReport(aj);
  const rep = new Set(pend ? (pend.bales || []).map(String) : []);
  const mark = (u) => (got.has(String(u)) ? ' ✅' : rep.has(String(u)) ? ' 🛂' : '');
  const byDesign = new Map();
  ds.forEach((d, i) => {
    if (!byDesign.has(d.design)) byDesign.set(d.design, []);
    byDesign.get(d.design).push({ d, i });
  });
  const out = [];
  let cut = false;
  for (const [design, list] of byDesign) {
    out.push(designHead(design));
    for (const { d, i } of list) {
      const parts = [];
      const bales = Array.isArray(d.bales) ? d.bales.map(String) : [];
      if (intOf(d.sent) > 0 || bales.length) {
        const nums = numsWithin(bales.map((b) => `${transferPurpose.md(b)}${mark(b)}`), cap);
        if (nums.cut) cut = true;
        parts.push(`${intOf(d.sent) || bales.length}B${nums.text}`);
      }
      if (intOf(d.thans) > 0) parts.push(`${intOf(d.thans)}t${mark(transferUnits.looseToken(i))}`);
      const diff = transferUnits.diffWords(d);
      out.push(` • ${transferPurpose.md(transferUnits.shadeText(d))} · ${parts.length ? parts.join(' + ') : 'nothing loaded'}${diff ? `  ${diff}` : ''}`);
    }
  }
  if (cut) out.push(transferPurpose.italic(opts.chip === false ? BALES_NOTE_CARD : BALES_NOTE_HERE));
  return out.join('\n');
}

/**
 * TRF-21 — "✅ 6 of 10 received · 🚚 4 still on the road (P7, P8, P9, P10)".
 * Empty unless a delivery has been confirmed while something is still
 * outstanding, so every pre-TRF-21 card stays byte-identical.
 */
function receiptLine(aj, row = null) {
  const st = transferService.receiptState(aj);
  if (!st.partial) return '';
  const status = row ? String(row.status || '') : 'pending';
  if (unitsBt(aj)) {
    // TRF-26 — counted in B + t; a line's loose thans are one unit, named
    // by its colour and count, never by a bale number (D6).
    const rest = `${unitQty(aj, st.remaining)}`;
    const list = unitWords(aj, st.remaining, BALE_PREVIEW_MAX);
    if (status === 'rejected') {
      return `\n✅ *${unitQty(aj, st.received)} received* at ${transferPurpose.md(aj.to)} · ↩ ${rest} returned to ${transferPurpose.md(aj.from)} (${list})`;
    }
    if (status !== 'pending') return '';
    return `\n✅ *${transferUnits.fractionText(aj, st.received)} received* · 🚚 ${rest} still on the road (${list})`;
  }
  if (status === 'rejected') {
    // The rest went home when the transfer was rejected — say so, never
    // "still on the road" under a ❌ Closed line.
    return `\n✅ *${st.received.length} received* at ${aj.to} · ↩ ${st.remaining.length} returned to ${aj.from}`
      + ` (${baleListPreview(st.remaining)})`;
  }
  if (status !== 'pending') return '';
  return `\n✅ *${st.received.length} of ${st.bales.length} received* · 🚚 ${st.remaining.length} still on the road`
    + ` (${baleListPreview(st.remaining)})`;
}

/**
 * TRF-12 — transfers dispatched before per-line storage flattened their
 * picks into aj.bales only; rebuild the attribution from Inventory
 * (bale → design+shade) so their cards print numbers per row too. Mutates
 * the in-memory aj only — the sheet row is never rewritten. New dispatches
 * carry d.bales directly and skip the read.
 */
async function ensureLineBales(aj) {
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const ds = aj && aj.dispatched;
  if (!Array.isArray(ds) || !ds.length) return aj;
  if (ds.every((d) => Array.isArray(d.bales))) return aj;
  const pool = Array.isArray(aj.bales) ? aj.bales : [];
  if (!pool.length) return aj;
  try {
    const meta = new Map(); // pkg (lowercased) -> {design, shade}
    for (const r of await inventoryRepository.getAll()) {
      const k = String(r.packageNo || '').toLowerCase();
      if (k && !meta.has(k)) meta.set(k, { design: String(r.design || ''), shade: String(r.shade || '') });
    }
    for (const d of ds) {
      if (Array.isArray(d.bales)) continue;
      d.bales = pool.filter((p) => {
        const m = meta.get(String(p).toLowerCase());
        return m && norm(m.design) === norm(d.design) && sameShade(m.shade, d.shade);
      });
    }
  } catch (_) { /* cards fall back to bare rows */ }
  return aj;
}

/** One-line header: "*Lagos* → *Kano office* · 12 bale(s)". */
function headOf(aj) {
  // TRF-26 — a transfer that carries loose thans says `4B + 19t`; so does a
  // load beyond its order (review B1: transferUnits.loadInBt).
  if (transferUnits.loadInBt(aj)) return `${transferPurpose.bold(aj.from)} → ${transferPurpose.bold(aj.to)} · ${qtyOf(aj)}`;
  const n = (aj.dispatched || []).reduce((s, d) => s + d.sent, 0) || totalBales(aj);
  return `*${aj.from}* → *${aj.to}* · ${n} bale(s)`;
}

/**
 * TRF-26 — what a transfer that carries loose thans moves, `4B + 19t`: the
 * logged load once there is one, else the order. Only for such a transfer;
 * every other card keeps its own `N bale(s)`.
 */
function qtyOf(aj) {
  const counts = Array.isArray(aj.dispatched) && aj.dispatched.length
    ? transferUnits.loadCounts(aj) : transferUnits.requestCounts(aj);
  return transferUnits.qtyText(counts, { empty: '0B' });
}

/**
 * TRF-16 — "📅 Left IDUMOTA: 02 Aug 2026" for a dispatched transfer. Empty
 * before dispatch and for pre-TRF-16 rows (which never carried the date).
 */
function departedLine(aj) {
  if (!aj || !aj.dispatchedOn) return '';
  return `\n📅 Left ${aj.from}: *${fmtDate(aj.dispatchedOn)}*`;
}

/** Compact one-liner for list rows: "12 bale(s) · 80045 Senator · Lagos → Kano office". */
function compactOf(aj) {
  const designs = [...new Set((aj.lines || []).map((l) => l.design))].map((d) => {
    const cat = designCategoriesRepository.categoryOfSync(d);
    return cat ? `${d} ${cat}` : String(d);
  }).join(', ');
  // TRF-26 — `4B + 19t` for a transfer that carries loose thans. Last check
  // (R2) — and the LOAD once it is logged beyond its order (the one rule).
  const qty = transferUnits.loadInBt(aj) ? qtyOf(aj) : `${totalBales(aj)} bale(s)`;
  return `${qty} · ${designs} · ${aj.from} → ${aj.to}`;
}

/** Compact "8801, 8804 … (+N)" preview of a bale-number list. */
function baleListPreview(bales, max = BALE_PREVIEW_MAX) {
  const arr = bales || [];
  if (!arr.length) return '—';
  if (arr.length <= max) return arr.join(', ');
  return `${arr.slice(0, max).join(', ')} … (+${arr.length - max})`;
}

/** Total requested bales across every line. */
function totalBales(aj) {
  return (aj.lines || []).reduce((s, l) => s + (l.qty || 0), 0);
}

/**
 * Dispatcher's action card (Accept & dispatch / Decline). Used for the
 * submit-time DM and for re-sends from the My Tasks transfer queue.
 * TRF-19 — `statusLine` (waitingLine()) names whose move it is; empty
 * keeps the pre-TRF-19 card exactly as it was.
 * @returns {{text:string, kb:object}}
 */
function dispatcherCard(requestId, aj, receiverName, statusLine = '', opts = {}) {
  const status = statusLine ? `${statusLine}\n` : '';
  // TRF-25 §7 — an order sent knowingly while the same goods were open says
  // so to the person who will pack it, straight under the title.
  // Only on a transfer that says what it is for: an older row, or one raised
  // with the purpose steps switched off, keeps the card it always had.
  const second = aj.duplicateOf && transferPurpose.hasFacts(aj) ? `⧉ Second order · same goods as ${shortTransferRef(aj.duplicateOf)}\n` : '';
  return {
    text: `🚚 *Transfer ${shortTransferRef(requestId)} — please dispatch*\n${second}${status}${headOf(aj)}${purposeBlock(aj, opts.row)}\n${linesBlock(aj.lines)}\nReceiver: ${receiverName}\n\n_Accepting logs the actual ${transferUnits.carriesLoose(aj) ? 'goods' : 'bales'} you send. A load photo/PDF is required to complete the dispatch._`,
    kb: { inline_keyboard: [[
      { text: '✅ Accept & dispatch', callback_data: `trf:acc:${requestId}` },
      { text: '❌ Decline', callback_data: `trf:dec:${requestId}` },
    ]] },
  };
}

/**
 * Receiver's action card (Received / Reject). Used for the dispatch-time DM
 * and for re-sends from the My Tasks transfer queue.
 * @returns {{text:string, kb:object}}
 */
/** TRF-9 — tappable buttons that deliver the attached dispatch/receipt file
 *  on demand (the Drive URL in the detail text is no use on a phone). */
function docRows(requestId, aj) {
  const has = (d) => d && (d.fileId || d.url);
  const rows = [];
  if (has(aj.dispatchDoc)) rows.push([{ text: '📄 Dispatch doc', callback_data: `trf:vd:d:${requestId}` }]);
  // TRF-22 — one dispatch document, one receipt document per report: every
  // report with a file gets its own chip (`📎 Receipt 2`), three per row.
  const reports = transferService.receiptReports(aj).filter((r) => has(r.doc));
  if (reports.length) {
    rows.push(...chunk(reports.map((r) => ({ text: `📎 Receipt ${r.n}`, callback_data: `trf:vd:r:${requestId}:${r.n}` })), 3));
  } else if (has(aj.receiveDoc)) {
    rows.push([{ text: '📄 Receipt doc', callback_data: `trf:vd:r:${requestId}` }]);
  }
  return rows;
}

/**
 * TRF-22 — the receipt reports as lines on the admin's transfer card:
 * `📎 Receipt 1 · Musa · 07-Oct · 771, 772 · ✅ confirmed by Ajeet`.
 */
function reportsBlock(aj, names = {}) {
  const reports = transferService.receiptReports(aj);
  if (!reports.length) return '';
  const nameOf = (id) => mdEscape(names[String(id)] || String(id || '—'));
  const lines = reports.map((r) => {
    const verdict = r.status === 'confirmed' ? `✅ confirmed by ${nameOf(r.confirmedBy)}`
      : r.status === 'sent_back' ? `✖ cancelled by ${nameOf(r.sentBackBy)}${r.reason ? ` — ${mdEscape(r.reason)}` : ''}`
        : '🛂 awaiting an admin';
    // TRF-26 — a report of a loose load names its units, never a token.
    const bales = r.all && !(r.bales || []).length ? 'everything outstanding'
      : unitsBt(aj) ? unitWords(aj, r.bales || [], BALE_PREVIEW_MAX) : baleListPreview(r.bales || []);
    return `${r.doc && (r.doc.fileId || r.doc.url) ? '📎' : '📄'} Receipt ${r.n} · ${nameOf(r.by)} · ${fmtDate(r.on || r.at)} · ${bales} · ${verdict}`;
  });
  return `\n\n${lines.join('\n')}`;
}

/** Settings TRANSFER_RECEIPT_REVIEW (default 1): does a reported receipt wait for an admin? */
async function receiptReviewOn() {
  try {
    const v = (await require('../repositories/settingsRepository').getAll()).TRANSFER_RECEIPT_REVIEW;
    if (v === undefined || v === null || String(v).trim() === '') return true;
    return !['0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
  } catch (_) { return true; }
}

/** TRF-11 (owner 01-Aug) — bale-number chip on every transfer card: always
 *  the count ("📦 12 bales — view all", owner-preferred over inlining the
 *  numbers); tapping shows the full list as a popup (nothing parked in the
 *  chat). Empty before dispatch — bales are logged when the dispatcher
 *  accepts. */
function balesChipRow(requestId, aj) {
  const { bales, uids } = effectiveBales(aj);
  // TRF-26 — a load logged in B + t is gated on the rows it moves (a load of
  // loose thans alone has no complete bale number and still has a list) and,
  // when it carries loose thans, is labelled `📦 4B + 19t — view all`.
  if (loggedBt(aj) && transferUnits.carriesLoose(aj)) {
    if (!uids.length) return [];
    const qty = transferUnits.qtyText(transferUnits.loadCounts(aj), { empty: '0B' });
    return [[{ text: `📦 ${qty} — view all`, callback_data: `trf:bn:${requestId}` }]];
  }
  if (!bales.length) return [];
  const label = `📦 ${bales.length} bale${bales.length === 1 ? '' : 's'} — view all`;
  // trf:bn — NOT trf:bl, which is the dispatch picker's namespace.
  return [[{ text: label, callback_data: `trf:bn:${requestId}` }]];
}

/**
 * TRF-17 (owner, 04-Aug-2026) — "list of designs with the shade and along
 * with the shade the bale number separated by comma so that I can check with
 * the doc and perform reconciliation", in the SBL-2 sold-card grammar.
 *
 * A transfer stores only the printed NUMBERS (`aj.bales`); design and shade
 * live on the Inventory rows. `aj.baleUids` pins the exact rows that were
 * dispatched (TRF-INT1), so resolution is exact for any transfer created
 * since uids were recorded. Older transfers have numbers only, and a printed
 * number can exist in two warehouses — BUSINESS_RULES §2 says the bot never
 * picks, so those are grouped under a stated "design not recoverable" heading
 * rather than matched by guesswork.
 *
 * @returns {Promise<{text:string, groups:Array, all:Array<string>}>}
 */
/**
 * TRF-18 — which bale set a card should read: the dispatched one, or the
 * package parked for admin review. Review packages hold their numbers under
 * pendingDispatch until the approve consumes them.
 */
function effectiveBales(aj) {
  if (aj && aj.stage === 'admin_review' && aj.pendingDispatch) {
    return {
      bales: aj.pendingDispatch.bales || [],
      uids: aj.pendingDispatch.baleUids || [],
    };
  }
  return {
    bales: Array.isArray(aj && aj.bales) ? aj.bales : [],
    uids: Array.isArray(aj && aj.baleUids) ? aj.baleUids : [],
  };
}

async function buildBaleBreakdown(requestId, row, opts = {}) {
  const aj = (row && row.actionJSON) || {};
  // TRF-26 — a load that carries loose thans is listed from its STORED lines.
  if (loggedBt(aj) && transferUnits.carriesLoose(aj)) return btBreakdown(requestId, aj, opts);
  const { bales, uids } = effectiveBales(aj);
  const verified = opts.verified || [];

  let invRows = [];
  try { invRows = await inventoryRepository.getAll(); } catch (_) { invRows = []; }
  const byUid = new Map(invRows.map((r) => [String(r.baleUid), r]));
  const matched = uids.map((u) => byUid.get(String(u))).filter(Boolean);

  // designs: design -> shade -> { rows, bales[] }
  const designs = new Map();
  const seen = new Set();
  for (const r of matched) {
    if (!designs.has(r.design)) designs.set(r.design, new Map());
    const shades = designs.get(r.design);
    const sk = String(r.shade || '');
    if (!shades.has(sk)) shades.set(sk, { rows: [], bales: [] });
    const e = shades.get(sk);
    e.rows.push(r);
    const k = baleGroupKey(r);
    if (!seen.has(k)) { seen.add(k); e.bales.push(String(r.packageNo)); }
  }
  // Numbers the uids could not account for — never silently dropped.
  const shown = new Set([].concat(...[...designs.values()]
    .map((sh) => [].concat(...[...sh.values()].map((e) => e.bales)))));
  const unresolved = bales.map(String).filter((b) => !shown.has(b));

  // Counted in BALES, deliberately — unlike a customer supply, a transfer
  // moves whole bales and this card exists to check printed numbers against
  // the dispatch doc. TV-8's than-visibility rule (Kano office / Lagos office
  // show thans) would print "×50t" beside two bale numbers, which reads wrong
  // on a reconciliation list. The thans stay one tap away on the transfer card.
  const where = aj.from && aj.to ? `${aj.from} → ${aj.to}` : (aj.from || '');
  /**
   * The card with at most `cap` bale numbers a line (default: every number).
   * @returns {{text:string, cut:boolean}} `cut` = some numbers are not printed
   */
  const render = (cap = Infinity) => {
    let cut = false;
    const within = (list) => {
      const dotted = saleDocReconcile.dotted(list, verified).split(', ');
      if (dotted.length <= cap) return dotted.join(', ');
      cut = true;
      return cap > 0 ? `${dotted.slice(0, cap).join(', ')} … +${dotted.length - cap}` : `… ${dotted.length}`;
    };
    let text = `📦 *${shortTransferRef(requestId)}* — ${bales.length} bale${bales.length === 1 ? '' : 's'}\n`;
    if (where) text += `_${where}_\n`;
    // TRF-25 — the admins' approval card carries the customer and the date
    // under the route (and a short load before it is approved); the bale
    // peek that shares this builder passes nothing.
    if (Array.isArray(opts.purposeLines) && opts.purposeLines.length) text += `${opts.purposeLines.join('\n')}\n`;
    text += saleDocReconcile.statusLines(opts.status, bales.length, { partial: !!unresolved.length });

    for (const [design, shades] of designs) {
      const cat = designCategoriesRepository.categoryOfSync(design);
      text += `\n🧵 ${transferPurpose.bold(design)}${cat ? ` · ${cat}` : ''}\n`;
      for (const [shade, e] of shades) {
        text += ` • ${shadeText(shade)} ×${e.bales.length}B (${within(e.bales)})\n`;
      }
    }
    if (unresolved.length) {
      text += `\n🧵 _design not recoverable_ (${unresolved.length})\n`
        + ` • ${within(unresolved)}\n`
        + '_These came from an older transfer that stored numbers only. '
        + 'A printed number can exist in two warehouses, so they are not matched to a design by guesswork._\n';
    }
    if (cut) text += `_${BALES_NOTE_HERE}_\n`;
    return { text, cut };
  };
  return { text: render().text, all: bales.map(String), render };
}

/**
 * TRF-26 (spec 5d) — the bale list of a load that carries loose thans, from
 * its stored lines: `📦 *16Dec·01* — 4B + 19t`, the route, the total of thans,
 * each line in the bale-numbers view. An ADMIN reads where the loose thans
 * came from (`Loose from: 8803 (4)`); anyone else reads the complete bales'
 * numbers and one line that counts the loose thans, with no number (D6).
 * Reconcile reads the complete bales' numbers only and says how many loose
 * thans it does not cover. Same shape as buildBaleBreakdown.
 */
function btBreakdown(requestId, aj, opts = {}) {
  const admin = opts.admin === true;
  const { bales } = effectiveBales(aj);
  const counts = transferUnits.loadCounts(aj);
  const verified = opts.verified || [];
  const mark = verified.length ? (n) => saleDocReconcile.dotted([n], verified) : null;
  const where = aj.from && aj.to ? `${aj.from} → ${aj.to}` : (aj.from || '');
  const head = (design) => {
    const cat = designCategoriesRepository.categoryOfSync(design);
    return `🧵 ${transferPurpose.bold(design)}${cat ? ` · ${cat}` : ''}`;
  };
  const render = (cap = Infinity) => {
    const body = btViewBody(aj, 'n', { cap, admin, mark, head, diff: false });
    let text = `📦 ${transferPurpose.bold(shortTransferRef(requestId))} — ${transferUnits.qtyText(counts, { empty: '0B' })}\n`;
    if (where) text += `${transferPurpose.italic(where)}\n`;
    if (Array.isArray(opts.purposeLines) && opts.purposeLines.length) text += `${opts.purposeLines.join('\n')}\n`;
    const total = transferUnits.totalLine(aj);
    if (total) text += `${total}\n`;
    text += saleDocReconcile.statusLines(opts.status, bales.length, { partial: false });
    text += `\n${body.text}\n`;
    // Review B2 — the loose thans are said once, and only an admin reads a number.
    for (const l of looseReconcileLines(opts.status, counts, admin)) text += `${l}\n`;
    if (body.cut) text += `${transferPurpose.italic(BALES_NOTE_HERE)}\n`;
    return { text, cut: body.cut };
  };
  return { text: render().text, all: bales.map(String), render };
}

/**
 * A bale list too long for one Telegram message, in pieces that each fit.
 * Cut between lines; a single line longer than a message (one shade of
 * several hundred bales) is cut after a comma, and what is left of the
 * current piece is filled first. A piece that starts inside a design says
 * which design it continues, and the rest of a cut line says which line.
 * Every line of a bale list closes its own bold and italic, so no piece is
 * left with an open mark.
 * @returns {string[]}
 */
function splitForMessages(text, max = CARD_MAX) {
  const out = [];
  let cur = '';
  let header = ''; // the design line the current lines belong to
  const push = () => { if (cur.trim()) out.push(cur); cur = ''; };
  const add = (line) => {
    // A new piece that starts inside a design names the design first.
    if (!cur && header && line !== header && !/^🧵 /.test(line) && line.trim()) cur = `${header} (continued)`;
    cur = cur ? `${cur}\n${line}` : line;
  };
  const roomFor = () => max - (cur ? cur.length + 1 : (header ? header.length + 13 : 0));
  for (const line of String(text).split('\n')) {
    if (/^🧵 /.test(line)) header = line;
    let rest = line;
    for (;;) {
      if (rest.length <= roomFor()) { add(rest); break; }
      // A line that fits a message of its own moves to the next piece whole.
      if (rest.length + (header ? header.length + 13 : 0) <= max) { push(); continue; }
      // Longer than a message: cut after a comma. A piece with little room left is closed first.
      if (cur && roomFor() < 400) { push(); continue; }
      let at = rest.lastIndexOf(', ', roomFor() - 1);
      if (at <= 0) {
        if (cur) { push(); continue; }
        at = Math.max(1, roomFor() - 1);
      }
      add(rest.slice(0, at + 1));
      push();
      // ` • Shade 1 ×600B (10000, …` continues as ` • Shade 1, continued: …`.
      // TRF-26 — `    Bales: …` / `    Loose from: …` continue as `    Bales, continued: …`.
      const label = (line.match(/^( • .*?) ×\d+B \(/) || line.match(/^(\s+(?:Bales|Loose from)):/) || [])[1];
      rest = `${label ? `${label}, continued: ` : '   '}${rest.slice(at + 1).replace(/^ /, '')}`;
    }
  }
  push();
  return out;
}

/** Chips under the breakdown: the docs, and the reconcile toggle. */
function baleCardRows(requestId, aj, status) {
  const rows = [];
  const has = (d) => d && (d.fileId || d.url);
  const docs = [];
  if (has(aj.dispatchDoc)) docs.push({ text: '📄 Dispatch doc', callback_data: `trf:vd:d:${requestId}` });
  if (has(aj.receiveDoc)) docs.push({ text: '📄 Receipt doc', callback_data: `trf:vd:r:${requestId}` });
  if (docs.length) rows.push(docs);
  // Reconcile reads the DISPATCH doc — the numbers were pinned from what left
  // the origin, so that is the document they must agree with.
  if (has(aj.dispatchDoc)) {
    rows.push([{
      text: status && status.done ? '🔁 Re-check dispatch doc' : '🧮 Reconcile dispatch doc',
      callback_data: `trf:bnr:${requestId}`,
    }]);
  }
  // NAV-2 (owner, 07-Oct-2026: "It doesn't have the back button to go back and
  // check the transfer. It is going immediately to the main menu" … "an
  // immediate back button") — this peek is a message UNDER the transfer card,
  // so one step back is simply closing it: the card the tap came from is
  // still on screen, untouched. Nothing is redrawn, nothing jumps further.
  rows.push([{ text: '⬅ Back', callback_data: `trf:bnx:${requestId}` }]);
  return rows;
}

/** NAV-2 — ⬅ Back on the breakdown: the TRF-9b sweep at the top of every
 *  transfer tap has already taken the peek down; this only makes sure. */
async function closeBaleNumbers(bot, query) {
  await bot.answerCallbackQuery(query.id).catch(() => {});
  if (query.message && query.message.chat) {
    await bot.deleteMessage(query.message.chat.id, query.message.message_id).catch(() => {});
  }
  return true;
}

/** TRF-17 — the breakdown as its own ephemeral card, swept like a doc view. */
async function showBaleNumbers(bot, query, requestId) {
  const row = await transferService.findTransfer(requestId);
  // TRF-26 — a load logged in B + t is gated on the rows it moved: a load of
  // loose thans alone has no complete bale number and still has a list.
  const eff = row ? effectiveBales(row.actionJSON) : { bales: [], uids: [] };
  const bales = row && loggedBt(row.actionJSON) && transferUnits.carriesLoose(row.actionJSON) ? eff.uids : eff.bales;
  if (!row || !bales.length) {
    await bot.answerCallbackQuery(query.id, {
      text: row ? '📦 No bales logged yet — they are picked at dispatch.' : '🚚 Transfer not found or already purged.',
      show_alert: true,
    }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  // TRF-26 (D6) — where loose thans came from is for an admin's eyes only.
  const { text } = await buildBaleBreakdown(requestId, row, { admin: auth.isAdmin(String(query.from.id)) });
  // This is where EVERY number is: a list too long for one message goes out
  // in several, and the buttons ride the last.
  const parts = splitForMessages(text);
  for (let i = 0; i < parts.length; i += 1) {
    const last = i === parts.length - 1;
    const sent = await bot.sendMessage(query.message.chat.id, parts[i], {
      parse_mode: 'Markdown',
      ...(last ? { reply_markup: { inline_keyboard: baleCardRows(requestId, row.actionJSON || {}, null) } } : {}),
    }).catch(() => null);
    if (sent && sent.message_id) {
      require('../services/ephemeralDocs').track(bot, String(query.from.id), query.message.chat.id, sent.message_id);
    }
  }
  return true;
}

/**
 * TRF-17 — 🧮 reconcile: OCR the dispatch doc and redraw THIS card in place
 * with 🟢 on every digit-exact match. Never mutates a sheet — it is a reading
 * of the document against numbers that were already pinned by the dispatcher.
 */
/**
 * TRF-26 (review, B2) — reconcile the dispatch document against a load: the
 * complete bales' numbers are matched; a number read that is one of the
 * load's OPENED bales is not "doc-only" (its loose thans are on the load).
 * It is kept apart as `looseSeen`, which only an admin's card prints (D6).
 * A legacy load has no opened bale: today's result.
 */
function reconcileLoad(aj, digits) {
  const res = saleDocReconcile.reconcile(effectiveBales(aj).bales.map(String), digits);
  const pd = (aj && aj.pendingDispatch) || {};
  const opened = [
    ...(Array.isArray(aj && aj.openedBales) ? aj.openedBales : []),
    ...(Array.isArray(pd.openedBales) ? pd.openedBales : []),
    ...loadLinesOf(aj).flatMap((d) => (Array.isArray(d.looseFrom) ? d.looseFrom.map((x) => x && x.packageNo) : [])),
  ].map(String).filter((n) => n && !transferUnits.isLooseToken(n));
  const byDigits = new Map();
  for (const n of opened) {
    const k = saleDocReconcile.digitsOf(n);
    if (k && !byDigits.has(k)) byDigits.set(k, n);
  }
  const looseSeen = res.docOnly.filter((d) => byDigits.has(d)).map((d) => byDigits.get(d));
  return { ...res, docOnly: res.docOnly.filter((d) => !byDigits.has(d)), looseSeen };
}

/**
 * TRF-26 (review, B2) — what a reconcile says of the loose thans, in one
 * place: an admin is told they are counted and, when the document shows the
 * bales they came from, which (they match the loose thans); anyone else gets
 * one sentence with no number (D6).
 */
function looseReconcileLines(status, counts, admin) {
  if (!counts.thans) return [];
  const loose = `${counts.thans} loose than${counts.thans === 1 ? '' : 's'}`;
  if (!admin) return [`${loose} (counted, no numbers${status && status.done ? '; not read from the document' : ''})`];
  if (!status || !status.done) return [];
  const out = [`${loose} ${counts.thans === 1 ? 'is' : 'are'} counted, not read from the document.`];
  const seen = status.looseSeen || [];
  if (seen.length) out.push(`On the document, the bales the loose thans came from: ${transferPurpose.md(seen.slice(0, 8).join(', '))}${seen.length > 8 ? ` +${seen.length - 8} more` : ''}`);
  return out;
}

async function reconcileBaleNumbers(bot, query, requestId) {
  const chatId = query.message.chat.id;
  const userId = String(query.from.id);
  const messageId = query.message.message_id;
  const row = await transferService.findTransfer(requestId);
  if (!row) {
    await bot.answerCallbackQuery(query.id, { text: '🚚 Transfer not found or already purged.', show_alert: true }).catch(() => {});
    return true;
  }
  const aj = row.actionJSON || {};
  const parties = [String(row.user || ''), String(aj.dispatcher || ''), String(aj.receiver || '')];
  if (!parties.includes(userId) && !auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'This document is for the people on the transfer.', show_alert: true }).catch(() => {});
    return true;
  }
  const doc = aj.dispatchDoc;
  if (!doc || !doc.fileId) {
    await bot.answerCallbackQuery(query.id, { text: 'No dispatch document is attached to this transfer.', show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});

  const paint = async (status, verified) => {
    const bd = await buildBaleBreakdown(requestId, row, { status, verified, admin: auth.isAdmin(userId) });
    const text = fitBales(({ cap }) => bd.render(cap).text);
    await bot.editMessageText(text, {
      chat_id: chatId, message_id: messageId, parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: baleCardRows(requestId, aj, status) },
    }).catch(() => {});
  };
  await paint({ reading: true, at: 1, of: 1 }, []);

  const { digits, error } = await saleDocReconcile.readBaleDigits(bot, [doc]);
  // Review B2 — an opened bale's number is not doc-only (reconcileLoad).
  const res = reconcileLoad(aj, digits);
  await paint({ done: true, matched: res.matched, missing: res.missing, docOnly: res.docOnly, looseSeen: res.looseSeen, error }, res.verified);
  return true;
}

/* ── TRF-18 — the admin approval gate ─────────────────────────────────── */

/** Deterministic short token for a parked package (from its submit time). */
function pkgToken(pending) {
  const t = Date.parse((pending && pending.submittedAt) || '') || 0;
  return t.toString(36);
}

/* ── TRF-26 — a load in complete bales and loose thans, as admins read it ─ */

/**
 * TRF-26 — was the load on this row logged the new way (B + t)? A package
 * waiting for an admin says so on its park (`mode: 'bt'`, v2 picks); a load
 * on the road or settled carries its receipt units (`units`). A legacy row
 * never does, and keeps every card it had.
 */
function loggedBt(aj) {
  const a = aj || {};
  const pd = a.pendingDispatch;
  // TRF-26 (last check, R1) — a package of an ORDINARY load (no loose thans,
  // nothing beyond its order) is today's package: today's card, no view row.
  if (a.stage === 'admin_review' && pd && !pd.direct) return (pd.mode === 'bt' || transferUnits.isV2Picks(pd.picks)) && transferUnits.loadInBt(a);
  return Array.isArray(a.units);
}

/** TRF-26 — the lines of the load: the logged load, else the package waiting for an admin. */
function loadLinesOf(aj) {
  const a = aj || {};
  if (Array.isArray(a.dispatched)) return a.dispatched;
  return (a.pendingDispatch && Array.isArray(a.pendingDispatch.dispatched)) ? a.pendingDispatch.dispatched : [];
}

const viewOf = (v) => (transferUnits.VIEWS.includes(v) ? v : 'b');

/**
 * TRF-26 (spec 3.4) — the load's lines in one admin view, grouped by design:
 * `b` bales + thans · `t` in thans · `n` with the bale numbers (`Bales:` and,
 * for an admin only, `Loose from:` — D6). Names, shades and numbers are
 * escaped; `cap` per fitBalesAt.
 * @returns {{text:string, cut:boolean}} `cut` = some numbers are not printed
 */
function btViewBody(aj, view, opts = {}) {
  const cap = opts.cap === undefined ? Infinity : opts.cap;
  const admin = opts.admin !== false;
  const head = typeof opts.head === 'function' ? opts.head : designHead;
  const byDesign = new Map();
  for (const d of loadLinesOf(aj)) {
    if (!byDesign.has(d.design)) byDesign.set(d.design, []);
    byDesign.get(d.design).push(d);
  }
  const out = [];
  let cut = false;
  for (const [design, list] of byDesign) {
    out.push(head(design));
    for (const d of list) {
      const bales = Array.isArray(d.bales) ? d.bales.length : 0;
      const from = admin && Array.isArray(d.looseFrom) ? d.looseFrom.length : 0;
      // A card that cannot hold one number a line reads as the default view,
      // says so, and offers 📦 view all (never `2 bale(s)` on a line).
      const bare = view === 'n' && cap <= 0 && (bales || from);
      out.push(...transferUnits.adminLines(d, bare ? 'b' : view, { cap, esc: transferPurpose.md, loose: admin, mark: opts.mark || null }));
      if (view === 'n' && (bales > cap || from > cap)) cut = true;
      // Option A (D4) — a line that differs from its order says so under it.
      const diff = opts.diff === false ? '' : transferUnits.diffWords(d);
      if (diff) out.push(`    ${diff}`);
    }
  }
  return { text: out.join('\n'), cut };
}

/** TRF-26 — `🔁 Show in thans`: the one button that names the NEXT view (session-free). */
function viewRow(requestId, view, tok) {
  return [[{ text: transferUnits.viewChip(view), callback_data: `trf:vw:${requestId}:${transferUnits.nextView(view)}:${tok || '-'}` }]];
}

/**
 * TRF-26 — the doc rows of a B + t admin card: `📄 Dispatch doc` and `🧮
 * Reconcile dispatch doc` side by side (spec 3.4); the rest as docRows draws them.
 */
function btDocRows(requestId, aj, reconcile) {
  const rows = docRows(requestId, aj).map((r) => [...r]);
  if (!reconcile) return rows;
  const first = rows[0];
  if (first && first.length === 1 && first[0].callback_data === `trf:vd:d:${requestId}`) first.push(reconcile);
  else rows.push([reconcile]);
  return rows;
}

/**
 * TRF-26 (spec 3.4) — the admin's dispatch approval card of a package logged
 * in B + t. The head of today's card; the route with the load in B + t; the
 * total of thans; each line in the chosen view from the STORED package; the
 * difference from the order under a line; what was left out and why.
 */
function btReviewText(row, head, view, opts = {}) {
  const aj = row.actionJSON || {};
  const pending = aj.pendingDispatch || {};
  const counts = transferUnits.loadCounts(aj);
  const purpose = transferPurpose.linesOf(row, { seesName: opts.seesName !== false });
  const verified = opts.verified || [];
  const mark = verified.length ? (n) => saleDocReconcile.dotted([n], verified) : null;
  const done = opts.status && opts.status.done;
  return fitBalesAt(({ cap }) => {
    const body = btViewBody(aj, view, { cap, mark });
    const notes = dropNotes(pending.dropped, cap);
    // Reconcile reads the complete bales' numbers only (spec 3.4); review B2:
    // the opened bales the document shows match the loose thans (admins only).
    if (done) notes.push(...looseReconcileLines(opts.status, counts, true));
    if (body.cut) notes.push(transferPurpose.italic(BALES_NOTE_HERE));
    const text = `${head}${transferPurpose.bold(aj.from)} → ${transferPurpose.bold(aj.to)} · ${transferUnits.qtyText(counts, { empty: '0B' })}\n`
      + `${[transferUnits.totalLine(aj), ...purpose].filter(Boolean).map((l) => `${l}\n`).join('')}`
      + `${saleDocReconcile.statusLines(opts.status, (pending.bales || []).length, { partial: false })}`
      + `${body.text}${notes.length ? `\n${notes.join('\n')}` : ''}`;
    return text;
  });
}

/**
 * The card an admin sees when a non-admin dispatcher completes a package.
 * TRF-17 layout; reconciliation ON TAP only (owner, 05-Aug-2026 — the
 * later ruling; no OCR runs at card time).
 * TRF-26 — a package logged in B + t carries the view switch (`opts.view`),
 * and when it holds loose thans it is drawn in B + t (spec 3.4). A package
 * of complete bales keeps today's words in the default view (section 6).
 */
async function buildAdminReviewCard(requestId, row, opts = {}) {
  const aj = row.actionJSON || {};
  const pending = aj.pendingDispatch || {};
  let who = String(pending.submittedBy || aj.dispatcher || '');
  try { who = await require('../services/approvalCards').resolveUserLabel(who); } catch (_) { /* id is fine */ }
  // Markdown-hostile characters in a user-supplied name must not break the
  // card send — a parse failure here means the admin never sees the card.
  who = who.replace(/[*_`\[\]]/g, '');
  // Package token: approve/send-back act on THIS package. A card from
  // before a send-back must never approve a re-logged package unseen.
  const tok = pkgToken(pending);
  if (loggedBt(aj)) {
    // Review B1 — a package of complete bales MORE than its order is drawn in
    // B + t too, its difference under the line (rule 4): never today's words.
    const loose = transferUnits.loadInBt(aj);
    // A reconcile reads numbers: its marks are drawn on the bale-numbers view.
    const view = loose && opts.status ? 'n' : viewOf(opts.view);
    if (loose || view !== 'b') {
      const head = `🛂 *Transfer ${shortTransferRef(requestId)} — awaiting your approval*\n`
        + `📅 Left the store: ${fmtDate(pending.leftOn)}\n`
        + `🙋 Logged by ${who}\n`;
      const fitted = btReviewText(row, head, view, opts);
      const cut = fitted.cap !== Infinity && btViewBody(aj, view, { cap: fitted.cap }).cut;
      const reconcile = aj.dispatchDoc && aj.dispatchDoc.fileId ? {
        text: opts.status && opts.status.done ? '🔁 Re-check dispatch doc' : '🧮 Reconcile dispatch doc',
        callback_data: `trf:adrc:${requestId}`,
      } : null;
      const kb = [
        [{ text: '✅ Approve dispatch', callback_data: `trf:adok:${requestId}:${tok}` },
          { text: '↩️ Send back', callback_data: `trf:adrj:${requestId}:${tok}` }],
        ...viewRow(requestId, view, tok),
        ...(cut ? balesChipRow(requestId, aj) : []),
        ...btDocRows(requestId, aj, reconcile),
      ];
      return { text: fitted.text, kb: { inline_keyboard: kb } };
    }
  }
  const purposeLines = transferPurpose.linesOf(row, { seesName: opts.seesName !== false });
  if (purposeLines.length) {
    const sl = transferPurpose.shortLoggedLine(aj);
    if (sl) purposeLines.push(sl);
  }
  const bd = await buildBaleBreakdown(requestId, row, { ...opts, purposeLines });
  const head = `🛂 *Transfer ${shortTransferRef(requestId)} — awaiting your approval*\n`
    + `📅 Left the store: ${fmtDate(pending.leftOn)}\n`
    + `🙋 Logged by ${who}\n\n`;
  // A card nobody receives is a dispatch nobody can approve: it keeps to one
  // message, and when numbers had to be left out the 📦 chip lists them all.
  const fitted = fitBalesAt(({ cap }) => head + bd.render(cap).text);
  const body = fitted.text;
  const cut = bd.render(fitted.cap).cut;
  const kb = [
    [{ text: '✅ Approve dispatch', callback_data: `trf:adok:${requestId}:${tok}` },
      { text: '↩️ Send back', callback_data: `trf:adrj:${requestId}:${tok}` }],
    // TRF-26 — a package of complete bales logged the new way keeps today's
    // words, and still offers the other views.
    ...(loggedBt(aj) ? viewRow(requestId, 'b', tok) : []),
    ...(cut ? balesChipRow(requestId, aj) : []),
    ...docRows(requestId, aj),
  ];
  if (aj.dispatchDoc && aj.dispatchDoc.fileId) {
    kb.push([{
      text: opts.status && opts.status.done ? '🔁 Re-check dispatch doc' : '🧮 Reconcile dispatch doc',
      callback_data: `trf:adrc:${requestId}`,
    }]);
  }
  return { text: body, kb: { inline_keyboard: kb } };
}

/** DM every admin the review card (after the dispatch doc is attached). */
async function sendAdminReviewCards(bot, requestId) {
  const row = await transferService.findTransfer(requestId);
  if (!row || !row.actionJSON || row.actionJSON.stage !== 'admin_review') return;
  const card = await buildAdminReviewCard(requestId, row);
  for (const adminId of config.access.adminIds) {
    try {
      await bot.sendMessage(adminId, card.text, { parse_mode: 'Markdown', reply_markup: card.kb });
    } catch (e) { logger.warn(`transferFlow: review card to ${adminId} failed: ${e.message}`); }
  }
}

/** True when the tapped card's package token matches the parked package. */
async function packageTokenCurrent(requestId, tok) {
  const row = await transferService.findTransfer(requestId);
  const pending = row && row.actionJSON && row.actionJSON.pendingDispatch;
  // EDB-3 — a direct park (an admin's own dispatch, for the moment of its
  // flip) is no package: the stage guard downstream answers, as with none.
  if (!pending || pending.direct) return true; // stage guard downstream gives the precise message
  return String(tok || '') === pkgToken(pending);
}

/** trf:adok — approve: the stored package runs the REAL dispatch now. */
async function handleReviewApprove(bot, query, requestId, tok) {
  const userId = String(query.from.id);
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  if (!(await packageTokenCurrent(requestId, tok))) {
    await bot.answerCallbackQuery(query.id, {
      text: 'This card shows an OLDER package — the dispatcher re-logged since. Open 📋 Transfers and approve from the fresh card.',
      show_alert: true,
    }).catch(() => {});
    return true;
  }
  const res = await transferService.approveDispatch(requestId, userId);
  if (!res.ok && !res.tooLarge && Array.isArray(res.dropped) && res.dropped.length) {
    // TRF-26 (last check, R5) — a package logged the new way of which nothing
    // is left: the answer names what is gone and why (dropNotes' words for a
    // refusal); the package stays and nothing moves.
    const plain = [
      ...transferUnits.leftOutBales(res.dropped, { moment: 'refused' }),
      ...transferUnits.replayNotes(res.dropped, { moment: 'refused' }),
    ];
    const text = `Nothing was moved: nothing of this package is left to send.\n${plain.join('\n')}\n↩️ Send back so the dispatcher can re-log.`;
    if (text.length <= 200) {
      await bot.answerCallbackQuery(query.id, { text, show_alert: true }).catch(() => {});
    } else {
      await bot.answerCallbackQuery(query.id, { text: 'Nothing was moved — see the message below.' }).catch(() => {});
      await bot.sendMessage(query.message.chat.id, fitBales((o) => `⚠️ ${shortTransferRef(requestId)} — nothing was moved: nothing of this package is left to send.\n`
        + `${dropNotes(res.dropped, o.cap, 'refused').join('\n')}\n↩️ Send back so the dispatcher can re-log.`), { parse_mode: 'Markdown' }).catch(() => {});
    }
    return true;
  }
  if (!res.ok) {
    // The flip's own copy says "decline the transfer" — the dispatcher's
    // move, unreachable while parked. From this card the way out is ↩️.
    const msg = /decline the transfer/i.test(String(res.message))
      ? 'Every parked bale was taken by another transaction since review — ↩️ Send back so the dispatcher can re-log.'
      : res.message;
    await bot.answerCallbackQuery(query.id, { text: msg, show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const aj = res.aj;
  // The receiver hears about the goods NOW — card + the dispatch photo.
  try {
    const card = receiverCard(requestId, aj, await pushStatus(requestId, aj));
    await bot.sendMessage(aj.receiver, card.text, { parse_mode: 'Markdown', reply_markup: card.kb });
    if (aj.dispatchDoc && aj.dispatchDoc.fileId) {
      const send = (aj.dispatchDoc.mime || '').includes('pdf') ? 'sendDocument' : 'sendPhoto';
      await bot[send](aj.receiver, aj.dispatchDoc.fileId, { caption: `📸 Dispatch photo — ${requestId}` });
    }
  } catch (e) { logger.warn(`transferFlow: receiver DM failed: ${e.message}`); }
  const row = await transferService.findTransfer(requestId);
  await notifyAdmins(bot, requestId, aj, 'approved & dispatched 🚚', userId);
  if (row) await notifyRequester(bot, row, requestId, aj, 'approved & dispatched 🚚', userId);
  const shortNote = res.short ? '\n⚠️ _Partially dispatched — some lines were short of stock._' : '';
  // TRF-26 (last check, R1) — an ordinary load the replay trimmed is recorded
  // as today, and what was left out is still said in true words (dropNotes).
  const leftOut = Array.isArray(res.dropped) && res.dropped.length ? (cap) => dropNotes(res.dropped, cap, 'done') : null;
  const conflictNote = res.conflicts && res.conflicts.length && !leftOut
    ? `\n🚫 _NOT dispatched (taken by another transaction since review): ${res.conflicts.join(', ')}._`
    : '';
  const leftNote = (cap) => { const ns = leftOut ? leftOut(cap) : []; return ns.length ? `\n${ns.join('\n')}` : ''; };
  const dispatcher = aj.approvedBy !== String(aj.dispatcher || '') ? aj.dispatcher : null;
  // TRF-26 — a load of loose thans, one the replay trimmed, or one that is
  // more than the order: B + t per line, the total of thans, and what was
  // left out with the instruction of spec 5c. A load of complete bales as
  // picked keeps today's words (section 6).
  // Review B1 — the one rule (transferUnits.loadInBt), or a trimmed load.
  if (Array.isArray(aj.units) && (transferUnits.loadInBt(aj) || (res.dropped || []).length)) {
    const notes = (cap) => [transferUnits.totalLine(aj), transferUnits.loadDiffLine(aj), ...dropNotes(res.dropped, cap, 'done')].filter(Boolean);
    if (dispatcher) {
      await bot.sendMessage(dispatcher, fitBales((o) => {
        const ns = notes(o.cap);
        return `✅ *${shortTransferRef(requestId)} approved* — the goods are now in transit to ${transferPurpose.md(aj.to)}.${noticeLines(aj, row)}${ns.length ? `\n${ns.join('\n')}` : ''}`;
      }), { parse_mode: 'Markdown' }).catch(() => {});
    }
    await bot.editMessageText(
      fitBales((o) => {
        const lines = (aj.dispatched || []).map((d) => btLoadLine(d, o.cap));
        const ns = notes(o.cap);
        const cut = lines.some((l) => l.cut) ? `\n${transferPurpose.italic(BALES_NOTE_HERE)}` : '';
        return `🚚 *${shortTransferRef(requestId)} — approved by you, dispatched*\n${headOf(aj)}\n`
          + `${lines.map((l) => l.text).join('\n')}${cut}${ns.length ? `\n${ns.join('\n')}` : ''}`;
      }),
      { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          ...balesChipRow(requestId, aj), ...docRows(requestId, aj),
          [{ text: '🔎 View details', callback_data: `trf:info:${requestId}` }],
        ] } },
    ).catch(() => {});
    return true;
  }
  if (dispatcher) {
    // The dispatcher packed the physical load — bales dropped between
    // review and approval are exactly what they must hear about.
    await bot.sendMessage(dispatcher,
      leftOut
        ? fitBales((o) => `✅ *${shortTransferRef(requestId)} approved* — the goods are now in transit to ${aj.to}.${noticeLines(aj, row)}${shortNote}${leftNote(o.cap)}`)
        : `✅ *${shortTransferRef(requestId)} approved* — the goods are now in transit to ${aj.to}.${noticeLines(aj, row)}${shortNote}${conflictNote}`,
      { parse_mode: 'Markdown' }).catch(() => {});
  }
  // The edited card stays useful: bale list, docs, and the detail expander —
  // when the approver is the only admin, this edit IS the dispatch brief.
  await bot.editMessageText(
    fitBales((o) => `🚚 *${shortTransferRef(requestId)} — approved by you, dispatched*\n${headOf(aj)}\n${dispatchedBlock(aj, o)}${shortNote}${conflictNote}${leftNote(o.cap)}`),
    { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [
        ...balesChipRow(requestId, aj), ...docRows(requestId, aj),
        [{ text: '🔎 View details', callback_data: `trf:info:${requestId}` }],
      ] } },
  ).catch(() => {});
  return true;
}

/** trf:adrj — send back: stage returns to requested, the dispatcher re-logs. */
async function handleReviewSendBack(bot, query, requestId, tok) {
  const userId = String(query.from.id);
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  if (!(await packageTokenCurrent(requestId, tok))) {
    await bot.answerCallbackQuery(query.id, {
      text: 'This card shows an OLDER package — open 📋 Transfers for the current one.',
      show_alert: true,
    }).catch(() => {});
    return true;
  }
  const res = await transferService.sendBackFromReview(requestId, userId);
  if (!res.ok) {
    await bot.answerCallbackQuery(query.id, { text: res.message, show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const aj = res.aj;
  // Other admins hold live review cards; their taps now refuse on the
  // package token, but they still deserve to know why.
  await notifyAdmins(bot, requestId, aj, 'sent back to the dispatcher ↩️', userId);
  if (aj.dispatcher) {
    await bot.sendMessage(aj.dispatcher,
      `↩️ *${shortTransferRef(requestId)} sent back by admin* — nothing moved. `
      + `Open the transfer and log the bales again.${noticeLines(aj, null)}`,
      { parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[{ text: '🚚 Open transfer', callback_data: `trf:card:${requestId}` }]] } })
      .catch(() => {});
  }
  await bot.editMessageText(
    `↩️ *${shortTransferRef(requestId)} — sent back to the dispatcher*\n${headOf(aj)}\nNothing moved.`,
    { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown' },
  ).catch(() => {});
  return true;
}

/** trf:adrc — reconcile the review card in place (on tap only). */
async function handleReviewReconcile(bot, query, requestId) {
  const userId = String(query.from.id);
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  const row = await transferService.findTransfer(requestId);
  const aj = row && row.actionJSON;
  if (!row || aj.stage !== 'admin_review') {
    await bot.answerCallbackQuery(query.id, { text: `Transfer is ${stateLabel(row)} — nothing to check.`, show_alert: true }).catch(() => {});
    return true;
  }
  const doc = aj.dispatchDoc;
  if (!doc || !doc.fileId) {
    await bot.answerCallbackQuery(query.id, { text: 'No dispatch document attached.', show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const chatId = query.message.chat.id;
  const messageId = query.message.message_id;
  const paint = async (status, verified) => {
    const card = await buildAdminReviewCard(requestId, row, { status, verified });
    await bot.editMessageText(card.text, {
      chat_id: chatId, message_id: messageId, parse_mode: 'Markdown', reply_markup: card.kb,
    }).catch(() => {});
  };
  await paint({ reading: true, at: 1, of: 1 }, []);
  const { digits, error } = await saleDocReconcile.readBaleDigits(bot, [doc]);
  // The OCR takes seconds; if another admin approved or sent back meanwhile,
  // repainting would resurrect live Approve buttons on a settled transfer.
  const fresh = await transferService.findTransfer(requestId);
  if (!fresh || !fresh.actionJSON || fresh.actionJSON.stage !== 'admin_review') {
    await bot.editMessageText(
      `🚚 *${shortTransferRef(requestId)}* — ${stateLabel(fresh)}\n_The package was handled while the doc was being read._`,
      { chat_id: chatId, message_id: messageId, parse_mode: 'Markdown' }).catch(() => {});
    return true;
  }
  // Review B2 — an opened bale's number is not doc-only (reconcileLoad).
  const res = reconcileLoad(aj, digits);
  await paint({ done: true, matched: res.matched, missing: res.missing, docOnly: res.docOnly, looseSeen: res.looseSeen, error }, res.verified);
  return true;
}

/**
 * @param {object} [opts]
 * @param {(o:{cap:number})=>string} [opts.prefix] words sent in front of the
 *   card in the same message (what a confirmation just did, a reminder's
 *   heading), with their own line break at the end: they are fitted
 *   together with the card, so the message as a whole keeps to one message.
 *   Words added to `text` AFTER it is built are not counted: never do that.
 */
function receiverCard(requestId, aj, statusLine = '', opts = {}) {
  // TRF-26 (spec 3.5) — a load received in complete bales and loose thans:
  // the total of thans under the route, and the difference from the order in
  // words where today's card says "short of stock" (option A, D4).
  const bt = unitsBt(aj);
  const diffLine = bt ? transferUnits.loadDiffLine(aj) : '';
  const shortNote = bt ? (diffLine ? `\n${diffLine}` : '')
    : (aj.short ? '\n⚠️ _Partially dispatched — some lines were short of stock._' : '');
  const total = bt ? transferUnits.totalLine(aj) : '';
  const head = `${headOf(aj)}${total ? `\n${total}` : ''}`;
  const status = statusLine ? `${statusLine}\n` : '';
  const front = (o) => (typeof opts.prefix === 'function' ? opts.prefix(o) : '');
  // TRF-26 (spec 3.4) — an ADMIN who opens the card of a load logged the new
  // way gets the view switch; in another view the lines are drawn in it.
  const viewing = opts.admin === true && loggedBt(aj);
  const view = viewing ? viewOf(opts.view) : 'b';
  const block = (o) => {
    if (view === 'b') return dispatchedBlock(aj, o);
    const body = btViewBody(aj, view, { cap: o.cap });
    return `${body.text}${body.cut ? `\n${transferPurpose.italic(BALES_NOTE_HERE)}` : ''}`;
  };
  const viewRows = viewing ? viewRow(requestId, view, transitTok(aj)) : [];
  // TRF-22 — a report is with the admins: the receiver's card shows it and
  // offers nothing to tap until they decide (no second report over the same bales).
  const pend = transferService.pendingReport(aj);
  if (pend) {
    // TRF-26 — the units of a loose load are named outside any italic (a
    // colour name with a Markdown character must not break the card).
    const waits = bt
      ? `\n\n🛂 Receipt ${pend.n} (${unitWords(aj, pend.bales || [], BALE_PREVIEW_MAX)}) is with the admins to confirm — nothing to do until they decide. You will be told.`
      : `\n\n🛂 _Receipt ${pend.n} (${baleListPreview(pend.bales || [])}) is with the admins to confirm — nothing to do until they decide. You will be told._`;
    return {
      text: fitBales((o) => `${front(o)}📦 *Transfer ${shortTransferRef(requestId)} incoming*\n${status}${head}${purposeBlock(aj, opts.row)}${departedLine(aj)}\n${block(o)}${shortNote}${receiptLine(aj)}`
        + waits),
      kb: { inline_keyboard: [...viewRows, ...balesChipRow(requestId, aj), ...docRows(requestId, aj)] },
    };
  }
  // TRF-21 (owner, 30-Sep-2026) — the goods seldom arrive in one batch. ✅
  // Received still confirms everything outstanding; when more than one bale
  // is still on the road, a second door lets the receiver tick the ones
  // that arrived NOW (unticked list — BUSINESS_RULES §2, the bot never
  // pre-ticks) and leaves the rest in transit for a later delivery.
  const st = transferService.receiptState(aj);
  // One printed number on two lines is two bales (two containers); a
  // number-keyed tick list cannot tell them apart, so that load is
  // received in one go.
  const repeated = bt ? unitsRepeat(aj, st.bales) : new Set(st.bales).size !== st.bales.length;
  const prompt = st.partial
    ? `\n\n✅ Received confirms the remaining ${bt ? unitQty(aj, st.remaining) : st.remaining.length} — a photo/PDF of the goods is required:`
    : `${repeated ? '\n_This load carries the same bale number twice — it is received in one go._' : ''}`
      + '\n\nConfirm when the goods arrive and match — a photo/PDF of the received goods is required:';
  const someRow = st.remaining.length > 1 && !repeated
    ? [[{ text: '📦 Only some arrived — tick them', callback_data: `trf:rcvp:${requestId}` }]]
    : [];
  // TRF-24 — the last report was cancelled: its reason stays on the card
  // until the receiver reports again, so the instruction is in front of
  // him where he acts and not only in a message that scrolls away. (The
  // cancellation message itself already says it — `opts.noCancelNote`.)
  const reports = transferService.receiptReports(aj);
  const lastReport = reports[reports.length - 1];
  const cancelled = !opts.noCancelNote && lastReport && lastReport.status === 'sent_back'
    ? `\n\n✖ Receipt ${lastReport.n} was cancelled${lastReport.reason ? ` — ${mdEscape(lastReport.reason)}` : ''}`
    : '';
  return {
    text: fitBales((o) => `${front(o)}📦 *Transfer ${shortTransferRef(requestId)} incoming*\n${status}${head}${purposeBlock(aj, opts.row)}${departedLine(aj)}\n${block(o)}${shortNote}${receiptLine(aj)}${cancelled}${prompt}`),
    kb: { inline_keyboard: [[
      { text: '✅ Received', callback_data: `trf:rcv:${requestId}` },
      { text: '⚠️ Reject', callback_data: `trf:rej:${requestId}` },
    ], ...someRow, ...viewRows,
    // TRF-11 bale chip + TRF-9 docs — let the receiver check the load
    // against the numbers and the dispatcher's file BEFORE tapping Received.
    ...balesChipRow(requestId, aj), ...docRows(requestId, aj)] },
  };
}

/** Human state label from a live queue row (status + stage). */
function stateLabel(row) {
  if (!row) return 'unknown';
  if (row.status === 'approved') return 'received ✅';
  if (row.status === 'rejected') return 'closed ❌';
  const stage = row.actionJSON && row.actionJSON.stage;
  if (stage === 'admin_review') return 'awaiting admin approval 🛂';
  if (stage === 'in_transit') {
    // TRF-21 — part of the load is here; the row is neither "in transit"
    // nor "received" and must say so.
    const st = transferService.receiptState(row.actionJSON);
    // TRF-26 — a load received in complete bales and loose thans: `2/4B + 6/19t`.
    if (st.partial && unitsBt(row.actionJSON)) return `partly received 📦 (${transferUnits.fractionText(row.actionJSON, st.received)})`;
    if (st.partial) return `partly received 📦 (${st.received.length} of ${st.bales.length})`;
    return 'in transit 🚚';
  }
  return 'awaiting dispatch ⏳';
}

/**
 * TRF-19 (owner, 14-Sep-2026: "I am not able to see the exact status of
 * this transfer. Where is it pending? Under whose approval or
 * acceptance?").
 *
 * Every transfer card was written FOR its actor — "please dispatch" told
 * the dispatcher what to do but never said WHO the dispatcher was. An
 * admin may open any actor's card (BUSINESS_RULES §8: "the admin may act
 * in either seat"), so the owner read a card addressed to someone else
 * with no way to tell whose move it was.
 *
 * One line, on every card and list row: the stage, the person it waits
 * on, who raised it, and how long it has been sitting. "With X" is PAY-2's
 * shipped vocabulary (`🏦 With finance to pay`) and does not read as an
 * accusation when the holder is the person reading the card.
 *
 * The clock is the STAGE's own stamp, never always the raise date: an
 * in-transit transfer that left yesterday is 1 day with its receiver even
 * if it was ordered a fortnight ago.
 *
 * @param {object} row live ApprovalQueue row (status, createdAt, user)
 * @param {object} names id → display name map (nameMap())
 * @returns {string} one Markdown line, no trailing newline
 */
function waitingLine(row, names = {}) {
  if (!row) return '';
  const aj = row.actionJSON || {};
  // TRM-1 class: these are free-typed names from the Users sheet, rendered
  // into a legacy-Markdown card. One stray `_` and the card 400s on "can't
  // parse entities" — and a transfer card that cannot be delivered is worse
  // than one that says nothing.
  const raw = (id) => names[String(id)] || (id ? String(id) : 'someone');
  const nameOf = (id) => mdEscape(raw(id));
  // Inside bold nothing is escaped (a backslash there would be printed), so
  // the bold phrases take the name as typed; a name that holds the bold mark
  // itself is printed plain.
  const B = transferPurpose.bold;
  const raised = row.user ? ` · raised by ${nameOf(row.user)}` : '';
  const pd = aj.pendingDispatch || {};
  if (String(row.status) === 'approved') {
    return `✅ ${B(`Received by ${raw(aj.receiver)}`)}${row.resolvedAt ? ` · ${fmtDate(row.resolvedAt)}` : ''}`;
  }
  if (String(row.status) === 'rejected') {
    const by = row.approver ? ` by ${String(row.approver)}` : '';
    // TRF-21 — rejected after a partial delivery: only the rest went home.
    const st = transferService.receiptState(aj);
    // TRF-26 — what went home and what stayed, counted in B + t.
    const where = st.received.length && unitsBt(aj)
      ? `${unitQty(aj, st.remaining)} back at ${mdEscape(aj.from || 'the source')} · ${unitQty(aj, st.received)} kept at ${mdEscape(aj.to || 'the destination')}`
      : st.received.length
      ? `${st.remaining.length} bale(s) back at ${mdEscape(aj.from || 'the source')} · ${st.received.length} kept at ${mdEscape(aj.to || 'the destination')}`
      : `bales back at ${mdEscape(aj.from || 'the source')}`;
    return `❌ ${B(`Closed${by}`)} · ${where}`
      + `${row.resolvedAt ? ` · ${fmtDate(row.resolvedAt)}` : ''}`;
  }
  if (aj.stage === 'admin_review') {
    // The clock starts when the package was PARKED, not when the transfer
    // was raised — the admins have only held it since then.
    return `🛂 *With the admins to approve* · logged by ${nameOf(pd.submittedBy || aj.dispatcher)}`
      + `${waitedFor(pd.submittedAt || row.createdAt)}`;
  }
  if (aj.stage === 'in_transit') {
    const left = aj.dispatchedOn ? ` · left ${fmtDate(aj.dispatchedOn)}` : '';
    // TRF-22 — a reported receipt waits on the admins, from the report.
    const pend = transferService.pendingReport(aj);
    if (pend) {
      return `🛂 *Receipt ${pend.n} with the admins to confirm* · reported by ${nameOf(pend.by)}${waitedFor(pend.at)}`;
    }
    // TRF-21 — after a partial delivery the receiver holds only the rest,
    // and the clock restarts at the last confirmation, not at dispatch.
    const st = transferService.receiptState(aj);
    if (st.partial) {
      // TRF-26 — `2/4B + 6/19t received` for a load with loose thans.
      const got = unitsBt(aj) ? transferUnits.fractionText(aj, st.received) : `${st.received.length} of ${st.bales.length}`;
      return `🚚 ${B(`With ${raw(aj.receiver)} to confirm the rest`)} · ${got} received${left}`
        + `${waitedFor(aj.lastReceivedAt || aj.dispatchedAt || row.createdAt)}`;
    }
    return `🚚 ${B(`With ${raw(aj.receiver)} to confirm arrival`)}${left}`
      + `${waitedFor(aj.dispatchedAt || row.createdAt)}`;
  }
  // A sent-back package is back in the dispatcher's hands, but the clock
  // that matters is the send-back, not the original raise.
  if (aj.reviewSentBackAt) {
    return `↩️ ${B(`Back with ${raw(aj.dispatcher)} to re-log`)} · sent back by `
      + `${nameOf(aj.reviewSentBackBy)}${waitedFor(aj.reviewSentBackAt)}`;
  }
  return `⏳ ${B(`With ${raw(aj.dispatcher)} to dispatch`)}${raised}${waitedFor(row.createdAt)}`;
}

/** " · 3d waiting" / " · today" from a createdAt stamp; '' when unparsable. */
function waitedFor(createdAt) {
  const t = Date.parse(String(createdAt || ''));
  if (!Number.isFinite(t)) return '';
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return ' · today';
  return ` · ${days}d waiting`;
}

/* ── admin cards: short by default, expand on demand ───────────────────── */

/** One-line admin card (the default the admin sees). */
function shortCard(requestId, aj, label) {
  // TRF-26 (last check, R3) — the one rule: a load beyond its order too.
  if (transferUnits.loadInBt(aj)) {
    // TRF-26 — `4B + 19t`, and the stores outside any bold (a name with a
    // Markdown character must not make Telegram refuse the notice).
    return `🚚 *${shortTransferRef(requestId)}* ${label} — ${qtyOf(aj)} · ${transferPurpose.md(aj.from)} → ${transferPurpose.md(aj.to)}`;
  }
  const n = (aj.dispatched || []).reduce((s, d) => s + d.sent, 0) || totalBales(aj);
  return `🚚 *${shortTransferRef(requestId)}* ${label} — ${n} bale(s) · ${aj.from} → ${aj.to}`;
}
function viewMoreKb(requestId) {
  return { inline_keyboard: [[{ text: '🔍 View details', callback_data: `trf:info:${requestId}` }]] };
}

/* ── TRF-25: what the transfer is for, for whom and by when ─────────────── */

/**
 * The transfer as a row with a status: the stored row when one is in hand,
 * else an OPEN transfer (a builder given only the actionJSON is drawing a
 * card for someone who still has to act).
 */
function liveRow(aj, row) {
  return { status: 'pending', ...(row || {}), actionJSON: aj || {} };
}

/**
 * The two lines that sit directly under the line naming the route (rule
 * R1): `👤 For customer *X*` and `📅 Needed by *14-Dec-2026* · in 3d`. ''
 * for a transfer raised before TRF-25, so its card is byte for byte as
 * before. Names come escaped from transferPurpose.
 * @param {object} aj the actionJSON the card prints
 * @param {object} [row] the stored row (status, resolvedAt); absent = open
 * @param {boolean} [seesName] false for a reader who is not on the transfer
 * @returns {string} '' or '\n'-prefixed lines
 */
function purposeBlock(aj, row, seesName = true) {
  const ls = transferPurpose.linesOf(liveRow(aj, row), { seesName });
  return ls.length ? `\n${ls.join('\n')}` : '';
}

/**
 * The one short line of a notice (R2), plus — for the notices of the person
 * who raised it and of the admins — the short-load line (R6).
 * @returns {string} '' or '\n'-prefixed lines
 */
function noticeLines(aj, row, { shortLoad = false, seesName = true } = {}) {
  const out = [];
  const sh = transferPurpose.shortOf(liveRow(aj, row), { seesName });
  if (sh) out.push(sh);
  // TRF-26 (last check, R3) — a load logged beyond its order (or with loose
  // thans) says its difference from the order even with no short line.
  if (shortLoad && (sh || transferUnits.loadInBt(aj))) {
    const sl = transferPurpose.shortSentLine(aj);
    if (sl) out.push(sl);
  }
  return out.length ? `\n${out.join('\n')}` : '';
}

/**
 * R3 — the RECEIVED notice of a transfer for a customer ends with the
 * sentence that nothing is held. Only once the row is closed as received.
 */
function heldTail(aj, row) {
  if (!row || String(row.status) !== 'approved') return '';
  const h = transferPurpose.heldSentence(aj);
  return h ? `\n\n${h}` : '';
}

/** A notice: first line, the short line(s), the waiting line, the held sentence. */
function noticeText(requestId, aj, label, ctx, opts = {}) {
  const status = ctx && ctx.status ? `\n${ctx.status}` : '';
  return `${shortCard(requestId, aj, label)}${noticeLines(aj, ctx && ctx.row, opts)}${status}${heldTail(aj, ctx && ctx.row)}`;
}

/** True when `readerId` may name the transfer's customer (never throws). */
async function mayNameSafe(row, readerId) {
  // A transfer that closed without arriving (declined, rejected) is for
  // nobody any more: no customer is named on it.
  if (row && String(row.status || '').toLowerCase() === 'rejected') return false;
  try { return await transferAudience.mayName(row, readerId); } catch (_) { return false; }
}

/**
 * A notice's buttons: `👤 Name the customer` above `🔍 View details` for a
 * reader who may name a customer still to be named (spec §4), else today's
 * single button.
 */
async function noticeKb(requestId, aj, row, readerId) {
  const kb = viewMoreKb(requestId);
  if (!transferPurpose.canBeNamed(aj || {})) return kb;
  if (!(await mayNameSafe(liveRow(aj, row), readerId))) return kb;
  return { inline_keyboard: [[{ text: '👤 Name the customer', callback_data: `trf:nc:${requestId}` }], ...kb.inline_keyboard] };
}

/**
 * The buttons a transfer's own view gains (spec §4, §5): name the customer,
 * then move the date. Checked again on every tap by their own handlers.
 * @returns {Promise<Array<Array<object>>>}
 */
async function purposeRows(requestId, row, viewerId) {
  const out = [];
  const aj = (row && row.actionJSON) || {};
  if (!transferPurpose.hasFacts(aj) || !viewerId) return out;
  if (transferPurpose.canBeNamed(aj) && await mayNameSafe(row, viewerId)) {
    out.push([{ text: '👤 Name the customer', callback_data: `trf:nc:${requestId}` }]);
  }
  let moves = false;
  try { moves = transferAudience.mayMoveDate(row, viewerId); } catch (_) { moves = false; }
  if (moves) {
    out.push([{
      text: transferPurpose.isDay(aj.expectedOn) ? '📅 Change needed-by date' : '📅 Add needed-by date',
      callback_data: `trf:cd:${requestId}`,
    }]);
  }
  return out;
}

/**
 * APR-NAME (19-Dec-2026) — a closed transfer names who closed it. A row
 * stamped before that day may hold a bare number where an admin has no row
 * on the Users sheet: it is looked up again when the card is drawn. The
 * stored cell is never rewritten; anything that is not a bare number comes
 * back exactly as stored. Never throws.
 */
async function withCloser(row, bot) {
  if (!row || String(row.status) !== 'rejected' || !row.approver) return row;
  try {
    // With no bot of the caller's, the one bound at boot is asked.
    const shown = await require('../services/approverStamp').displayLabel(row.approver, bot);
    return shown && shown !== row.approver ? { ...row, approver: shown } : row;
  } catch (_) {
    return row;
  }
}

/** Best-effort id→name map for the people on a transfer. */
async function nameMap(ids) {
  const out = {};
  try {
    const users = await usersRepository.getAll();
    for (const u of users) out[String(u.user_id)] = u.name || String(u.user_id);
  } catch (_) { /* repo absent — fall back to raw ids */ }
  for (const id of ids) if (!out[String(id)]) out[String(id)] = String(id);
  return out;
}

/**
 * TRF-19 — the waiting line for a card being PUSHED (not opened from a
 * list), where only the requestId and the fresh actionJSON are in hand.
 * Best-effort: a failed read must never block the notification itself.
 * @returns {Promise<string>} the line, or '' when it cannot be built
 */
async function pushStatus(requestId, aj) {
  return (await pushContext(requestId, aj)).status;
}

/**
 * TRF-25 — pushStatus and the row it was built from: a notice needs the
 * row's status and close time to say "on time" / "late" and whether the
 * goods are here. `row` is null when the read failed (an open transfer).
 * @returns {Promise<{status:string, row:object|null}>}
 */
async function pushContext(requestId, aj) {
  try {
    const row = await transferService.findTransfer(requestId);
    const live = row || { requestId, actionJSON: aj, status: 'pending' };
    const names = await nameMap([aj.dispatcher, aj.receiver, live.user]);
    return { status: waitingLine({ ...live, actionJSON: aj }, names), row: row ? { ...row, actionJSON: aj } : null };
  } catch (e) {
    logger.warn(`transferFlow: status line unavailable for ${requestId}: ${e.message}`);
    return { status: '', row: null };
  }
}

/** Full detail card for the "View details" expansion. */
async function detailCard(row, opts = {}) {
  row = await withCloser(row);
  const aj = await ensureLineBales(row.actionJSON);
  const names = await nameMap([aj.dispatcher, aj.receiver]);
  const head = [
    `🚚 *${row.requestId}* — ${stateLabel(row)}`,
    waitingLine(row, await nameMap([aj.dispatcher, aj.receiver, row.user])),
    // TRF-26 — a load received in B + t carries its total of thans.
    headOf(aj) + (unitsBt(aj) && transferUnits.totalLine(aj) ? `\n${transferUnits.totalLine(aj)}` : '')
      + purposeBlock(aj, row, opts.seesName !== false) + departedLine(aj),
    // Names typed on the Users sheet, outside any bold: a `_` or a `*` in
    // one must not make Telegram refuse the transfer's own view.
    `Dispatcher: ${transferPurpose.md(String(names[String(aj.dispatcher)]))} · Receiver: ${transferPurpose.md(String(names[String(aj.receiver)]))}`,
    '',
  ];
  const tail = [];
  const rl = receiptLine(aj, row);
  if (rl) tail.push(rl.trim());
  // TRF-21 — every delivery on the record: when, who, which bales.
  const receipts = Array.isArray(aj.receipts) ? aj.receipts : [];
  if (receipts.length > 1 || (receipts.length === 1 && rl)) {
    const nm = await nameMap(receipts.map((r) => r.by));
    receipts.forEach((r, i) => {
      // A Drive id can carry `_`: as raw text it would pair with another
      // and blank the card (legacy Markdown) — a link entity is not parsed.
      // TRF-26 — a delivery of a loose load is counted in B + t, never by token.
      const what = unitsBt(aj) ? unitQty(aj, r.bales || []) : `${(r.bales || []).length} bale(s)`;
      tail.push(`📦 Delivery ${i + 1}: ${what} · ${fmtDate(r.on || r.at)} · ${mdEscape(nm[String(r.by)] || String(r.by || ''))}`
        + `${r.doc && r.doc.url ? ` · [📸 photo](${r.doc.url})` : ''}`);
    });
  }
  // TRF-12 — bale numbers now ride each row; the flat list is the chip's job.
  if (aj.dispatchDoc && aj.dispatchDoc.url) tail.push(`[📸 Dispatch photo](${aj.dispatchDoc.url})`);
  if (aj.receiveDoc && aj.receiveDoc.url) tail.push(`[📸 Receipt photo](${aj.receiveDoc.url})`);
  // The bale block takes what the rest of the view leaves of one message.
  return fitBales((o) => [
    ...head,
    aj.dispatched && aj.dispatched.length ? dispatchedBlock(aj, o) : linesBlock(aj.lines),
    ...tail,
  ].join('\n'));
}

/**
 * Brief every admin (except the actor) with the short card + expander.
 * TRF-19 — the one-line card named a STAGE and no person, so an admin's
 * own DM stream could not say who each transfer was sitting with either.
 */
async function notifyAdmins(bot, requestId, aj, label, excludeId, opts = {}) {
  const ctx = await pushContext(requestId, aj);
  // TRF-25 — the short line, and (R6) a load that left short says so.
  const text = noticeText(requestId, aj, label, ctx, { shortLoad: true });
  // `opts.skip` — admins an earlier try of the same announcement reached.
  const skip = new Set((opts.skip || []).map(String));
  const reached = [];
  const missed = [];
  for (const adminId of config.access.adminIds) {
    if (String(adminId) === String(excludeId) || skip.has(String(adminId))) continue;
    try {
      await bot.sendMessage(adminId, text, { parse_mode: 'Markdown', reply_markup: await noticeKb(requestId, aj, ctx.row, adminId) });
      reached.push(String(adminId));
    } catch (_) { missed.push(String(adminId)); /* best-effort */ }
  }
  return { reached, missed };
}

/** Brief the original requester when they're not an admin (avoids dupes). */
async function notifyRequester(bot, row, requestId, aj, label, actorId) {
  if (!row.user) return;
  if (String(row.user) === String(actorId)) return;
  if (config.access.adminIds.includes(String(row.user))) return;
  try {
    const ctx = await pushContext(requestId, aj);
    await bot.sendMessage(row.user, noticeText(requestId, aj, label, ctx, { shortLoad: true }),
      { parse_mode: 'Markdown', reply_markup: await noticeKb(requestId, aj, ctx.row || row, row.user) });
  } catch (_) { /* best-effort */ }
}

/**
 * TRF-25 (layout point 5) — the receiver who was told at Send that the goods
 * were coming is told when they are not: the same notice the person who
 * raised it gets. Same conditions as the heads-up.
 */
async function notifyHeadsUpReceiver(bot, row, requestId, aj, label, actorId) {
  if (!headsUpDue(row, aj, actorId)) return;
  try {
    const ctx = await pushContext(requestId, aj);
    await bot.sendMessage(aj.receiver, noticeText(requestId, aj, label, ctx),
      { parse_mode: 'Markdown', reply_markup: await noticeKb(requestId, aj, ctx.row || row, aj.receiver) });
  } catch (_) { /* best-effort */ }
}

/** True when the receiver of this transfer gets the heads-up at Send (and so hears of a decline). */
function headsUpDue(row, aj, actorId) {
  const a = aj || (row && row.actionJSON) || {};
  const receiver = String(a.receiver || '');
  if (!receiver || !transferPurpose.isForCustomer(a)) return false;
  if (row && String(row.user || '') === receiver) return false;
  if (String(actorId || '') === receiver) return false;
  if (config.access.adminIds.map(String).includes(receiver)) return false;
  return true;
}

/**
 * TRF-25 — the receiving store hears of a transfer at Send when it is for a
 * customer (named or still to be named) and the receiver is not the person
 * who raised it. Until now the store heard nothing before dispatch.
 * Best-effort: a notice that cannot be delivered never fails the Send.
 * @param {object} bot
 * @param {{requestId:string, user:string, createdAt?:string, actionJSON:object}} row the transfer just created
 * @param {string} actorId the person who sent it (never told again)
 * @returns {Promise<boolean>} false only when a notice was due and did not go out
 */
async function sendReceiverHeadsUp(bot, row, actorId) {
  try {
    const aj = (row && row.actionJSON) || {};
    if (!row || !headsUpDue(row, aj, actorId)) return true; // nothing to send: the step is done
    const requestId = row.requestId;
    const ctx = await pushContext(requestId, aj);
    const r = ctx.row || liveRow(aj, row);
    // TRF-26 — `4B + 19t` when the order carries loose thans.
    const n = transferUnits.carriesLoose(aj) ? qtyOf(aj) : `${totalBales(aj)} bale(s)`;
    const text = `🚚 *${shortTransferRef(requestId)}* is coming to ${transferPurpose.bold(aj.to || '?')} — ${n} from ${transferPurpose.md(aj.from || '?')}`
      + `${noticeLines(aj, r)}${ctx.status ? `\n${ctx.status}` : ''}`
      + '\n\n_Nothing to do yet. Your card with ✅ Received comes when the goods are on the road._';
    await bot.sendMessage(aj.receiver, text, { parse_mode: 'Markdown', reply_markup: await noticeKb(requestId, aj, r, aj.receiver) });
    return true;
  } catch (e) {
    logger.warn(`transferFlow: receiver heads-up failed: ${e.message}`);
    return false;
  }
}

/**
 * TRF-25 (decision 1) — a transfer somebody opens, or the hourly reminder
 * meets, may still owe its people the one line about the request of its new
 * customer: the decision could not be written onto it, or the request was
 * closed and its closing step never ran. It is settled here (one write, which
 * also takes the right to tell: transferService.syncCustomerDecision), and
 * then its people are told, once, whoever else opens it. A transfer that
 * closed without arriving gets its record put right and nobody is told.
 * Never throws.
 * @param {object} bot
 * @param {object|null} row the transfer as just read
 * @param {string} [exceptId] the reader, who sees it on the card itself
 * @returns {Promise<object|null>} the transfer as it stands now
 */
async function settleCustomerNotice(bot, row, exceptId = '') {
  try {
    if (!row || !transferService.owesDecisionNotice(row.actionJSON)) return row;
    const settled = await transferService.syncCustomerDecision(row.requestId);
    if (!settled) return row;
    if (settled.told) {
      await factsUi.tellCustomerDecision(bot, settled.row,
        { ...settled.outcome, name: (settled.row.actionJSON || {}).customer }, exceptId).catch(() => {});
    }
    return settled.row;
  } catch (e) {
    logger.warn(`transferFlow: settling the customer decision of ${row && row.requestId} failed: ${e.message}`);
    return row;
  }
}

/**
 * Expand / collapse an admin card in place. Session-free — reads the live
 * queue row, so it works on any card at any time, even days later.
 */
async function showInfo(bot, query, requestId, expand) {
  await bot.answerCallbackQuery(query.id).catch(() => {});
  let row = await transferService.findTransfer(requestId);
  const chatId = query.message.chat.id;
  const messageId = query.message.message_id;
  // TRF-25 — a transfer whose new customer was decided settles when somebody
  // opens it (see settleCustomerDecision): the reader sees it on the card.
  row = await settleCustomerNotice(bot, row, String((query.from && query.from.id) || ''));
  if (!row) {
    await bot.editMessageText('🚚 Transfer not found or already purged.', {
      chat_id: chatId, message_id: messageId, parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] },
    }).catch(() => {});
    return true;
  }
  const aj = row.actionJSON;
  // TRF-25 — the name is for the people on the transfer and the admins; an
  // old button in anyone else's hands reads "For a customer".
  const viewerId = String((query.from && query.from.id) || '');
  const seesName = transferAudience.seesName(row, viewerId);
  const text = expand
    ? await detailCard(row, { seesName })
    : `${shortCard(requestId, aj, stateLabel(row))}${noticeLines(aj, row, { seesName })}`;
  const kb = expand
    ? { inline_keyboard: [...(await purposeRows(requestId, row, viewerId)), ...balesChipRow(requestId, aj), ...docRows(requestId, aj), [{ text: '◀ Less', callback_data: `trf:less:${requestId}` }]] }
    : await noticeKb(requestId, aj, row, viewerId);
  try {
    await bot.editMessageText(text, {
      chat_id: chatId, message_id: messageId, parse_mode: 'Markdown',
      disable_web_page_preview: true, reply_markup: kb,
    });
  } catch (e) {
    if (isNotModified(e)) return true;
    // A view Telegram refuses must not leave the person on the screen they
    // tapped with no answer (after a saved change that invites a second tap):
    // the same words go out without the bold marks.
    logger.warn(`transferFlow: the view of ${requestId} was refused (${e.message}); sent plain`);
    const sent = await bot.sendMessage(chatId, transferPurpose.plain(text).slice(0, CARD_MAX),
      { disable_web_page_preview: true, reply_markup: kb }).catch(() => null);
    // One card with live buttons, not two: the tapped one gives its up.
    if (sent) await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }).catch(() => {});
  }
  return true;
}

/**
 * TRF-9 — deliver the attached dispatch/receipt file itself on tap. Works for
 * settled transfers too (the receipt trail outlives the pending card). Only
 * the people on the transfer (requester, dispatcher, receiver) and admins may
 * pull it — the load sheet carries designs and quantities.
 */
async function sendTransferDoc(bot, query, requestId, kind) {
  const chatId = query.message.chat.id;
  const userId = String(query.from.id);
  // TRF-22 — `trf:vd:r:<id>:<n>` fetches report n's document.
  let reportNo = 0;
  const mRep = String(requestId).match(/^(.+):(\d+)$/);
  if (mRep) { requestId = mRep[1]; reportNo = parseInt(mRep[2], 10); }
  const row = await transferService.findTransfer(requestId);
  if (!row) {
    await bot.answerCallbackQuery(query.id, { text: '🚚 Transfer not found or already purged.', show_alert: true }).catch(() => {});
    return true;
  }
  const aj = row.actionJSON || {};
  const parties = [String(row.user || ''), String(aj.dispatcher || ''), String(aj.receiver || '')];
  if (!parties.includes(userId) && !auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'This document is for the people on the transfer.', show_alert: true }).catch(() => {});
    return true;
  }
  const report = reportNo ? transferService.receiptReports(aj).find((r) => Number(r.n) === reportNo) : null;
  const doc = reportNo ? (report && report.doc) : (kind === 'receive' ? aj.receiveDoc : aj.dispatchDoc);
  const label = reportNo ? `Receipt ${reportNo}` : (kind === 'receive' ? 'Receipt' : 'Dispatch');
  if (!doc || (!doc.fileId && !doc.url)) {
    await bot.answerCallbackQuery(query.id, { text: `No ${label.toLowerCase()} document on this transfer.`, show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const ephemeralDocs = require('../services/ephemeralDocs');
  const caption = `📄 ${label} doc — ${shortTransferRef(requestId)}`;
  if (doc.fileId) {
    // Photos and PDFs need different send calls and reject each other's
    // file_ids; older docs have no stored mime, so try both.
    const photoFirst = /^image\//i.test(doc.mime || '');
    const attempts = photoFirst
      ? [() => bot.sendPhoto(chatId, doc.fileId, { caption }), () => bot.sendDocument(chatId, doc.fileId, { caption })]
      : [() => bot.sendDocument(chatId, doc.fileId, { caption }), () => bot.sendPhoto(chatId, doc.fileId, { caption })];
    for (const attempt of attempts) {
      try {
        const sentDoc = await attempt();
        // TRF-9b — a doc view is ephemeral: swept on the next tap or by
        // the DOC_VIEW_MINUTES backstop.
        if (sentDoc && sentDoc.message_id) ephemeralDocs.track(bot, userId, chatId, sentDoc.message_id);
        return true;
      } catch (_) { /* wrong kind / stale id — next */ }
    }
  }
  const fallback = doc.url
    ? `${caption}\n🔗 ${doc.url}`
    : `⚠️ Could not fetch the ${label.toLowerCase()} file — it may have expired.`;
  const sentNote = await bot.sendMessage(chatId, fallback).catch(() => null);
  if (sentNote && sentNote.message_id) ephemeralDocs.track(bot, userId, chatId, sentNote.message_id);
  return true;
}

/**
 * APC-1 Phase C — the dispatcher/receiver chain holds physical work
 * (ticked bales, an armed photo gate) in the ONE per-user session. A
 * second ✅ Accept / ✅ Received used to replace it silently: transfer A's
 * picks vanished, and the next photo completed only the newest gate. The
 * busy guard makes the switch EXPLICIT — continue the in-flight one, or
 * knowingly drop it.
 */
function busyWithAnotherTransfer(userId, requestId) {
  const s = sessionStore.get(String(userId));
  const BUSY_STEPS = ['dispatch_pick', 'dispatch_search', 'dispatch_open', 'dispatch_confirm', 'dispatch_date', 'await_doc', 'receive_pick'];
  return (s && s.type === SESSION_TYPE && s.requestId
    && String(s.requestId) !== String(requestId)
    && BUSY_STEPS.includes(s.step)) ? s : null;
}

/** APC-1 Phase C — `trf:sw:keep:<rid>` / `trf:sw:go:<action>:<rid>`. */
async function handleBusySwitch(bot, query, verb, rest) {
  const userId = String(query.from.id);
  const chatId = query.message.chat.id;
  await bot.answerCallbackQuery(query.id).catch(() => {});
  if (verb === 'keep') {
    const session = sessionStore.get(userId);
    if (!session || session.type !== SESSION_TYPE || String(session.requestId) !== rest) {
      await bot.sendMessage(chatId, '🚚 That session is no longer live — open 📋 My Tasks to pick it up.');
      return true;
    }
    if (session.step === 'dispatch_open') await showOpenBale(bot, chatId, userId); // TRF-26
    else if (['dispatch_pick', 'dispatch_search'].includes(session.step)) {
      // TRF-26 (review) — the grid is drawn, so the grid's taps must answer.
      if (session.bt) { session.step = 'dispatch_pick'; sessionStore.set(userId, session); }
      await showBalePicker(bot, chatId, userId);
    }
    else if (session.step === 'receive_pick') await showReceivePicker(bot, chatId, userId); // TRF-21
    else if (session.step === 'dispatch_confirm') await showDispatchConfirm(bot, chatId, userId);
    else if (session.step === 'dispatch_date') await showDepartureDates(bot, chatId, userId);
    else {
      await bot.sendMessage(chatId,
        `📸 Still waiting for the ${session.docKind === 'receive' ? 'receipt' : 'load'} photo for ${shortTransferRef(session.requestId)} — send it now.`);
    }
    return true;
  }
  // go:<action>:<requestId> — the drop was explicit; restart the new one.
  const cut = rest.indexOf(':');
  const action = rest.slice(0, cut);
  const rid = rest.slice(cut + 1);
  if (!['acc', 'rcv', 'rcvp'].includes(action) || !rid) return true;
  sessionStore.clear(userId);
  return handleAction(bot, query, rid, action);
}

async function handleAction(bot, query, requestId, action) {
  const userId = String(query.from.id);
  const chatId = query.message.chat.id;
  const row = await transferService.findTransfer(requestId);
  if (!row) {
    await bot.answerCallbackQuery(query.id, { text: 'Transfer not found or already closed.', show_alert: true });
    return true;
  }
  const aj = row.actionJSON;
  const isDispatchAction = action === 'acc' || (action === 'dec' && aj.stage === 'requested');
  const allowed = isDispatchAction ? aj.dispatcher : aj.receiver;
  if (userId !== String(allowed) && !auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'This action is for the assigned person only.', show_alert: true });
    return true;
  }
  // TRF-6/TRF-INT2: stale-card guard — cards can be tapped days later; refuse
  // taps that no longer match the live stage instead of relying on the
  // service. Decline is only valid BEFORE dispatch; Reject only AFTER — a
  // stale ❌ tapped post-dispatch must never perform a full revert.
  // TRF-22 — while a receipt is with the admins the receiver's buttons are
  // frozen: no second report, no reject, until the admin decides.
  if (['rcv', 'rcvp', 'rej', 'rejc'].includes(action) && transferService.pendingReport(aj)) {
    await bot.answerCallbackQuery(query.id, { text: `Receipt ${aj.pendingReceipt} is with the admins — wait for their decision.`, show_alert: true }).catch(() => {});
    return true;
  }
  if (row.status !== 'pending'
      || (action === 'acc' && aj.stage !== 'requested')
      || ((action === 'rcv' || action === 'rcvp') && aj.stage !== 'in_transit')
      || (action === 'dec' && aj.stage !== 'requested')
      || ((action === 'rej' || action === 'rejc') && aj.stage !== 'in_transit')) {
    await bot.answerCallbackQuery(query.id, { text: `Transfer is ${stateLabel(row)} — nothing to do here.`, show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});

  // TRF-INT2 — rejecting reverts the stock records to the source while the
  // goods sit at the destination: one accidental tap must not do that.
  if (action === 'rej') {
    // TRF-21 — only what is still on the road goes back; bales confirmed by
    // an earlier delivery are live at the destination and stay there.
    const st = transferService.receiptState(aj);
    const n = st.remaining.length;
    // TRF-26 — a loose load is counted in B + t (a line's loose thans are one unit).
    const bt = unitsBt(aj);
    const kept = st.received.length
      ? (bt ? ` The ${unitQty(aj, st.received)} already received stay at *${aj.to}*.`
        : ` The ${st.received.length} bale(s) already received stay at *${aj.to}*.`) : '';
    await bot.editMessageText(
      `⚠️ *Reject ${shortTransferRef(requestId)}?*\nThe records will return ${bt ? unitQty(aj, st.remaining) : `${n} bale(s)`} to *${aj.from}* — only do this if the goods are NOT being accepted at ${aj.to}.${kept}`,
      {
        chat_id: chatId, message_id: query.message.message_id, parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [
          [{ text: '⚠️ Yes — reject the transfer', callback_data: `trf:rejc:${requestId}` }],
          [{ text: '↩ Back', callback_data: `trf:card:${requestId}` }],
        ] },
      },
    ).catch(() => {});
    return true;
  }

  // APC-1 Phase C — Accept/Received replace the per-user session: refuse to
  // do that silently while ANOTHER transfer's picks or photo gate are live.
  if (action === 'acc' || action === 'rcv' || action === 'rcvp') {
    const busy = busyWithAnotherTransfer(userId, requestId);
    if (busy) {
      const curRef = shortTransferRef(busy.requestId);
      const newRef = shortTransferRef(requestId);
      const doing = busy.step === 'await_doc'
        ? 'waiting for its photo' : busy.step === 'receive_pick' ? 'ticking arrived bales' : 'picking bales';
      await bot.sendMessage(chatId,
        `✋ You are still ${doing} on *${curRef}*. Finish it first, or drop it and start *${newRef}* — dropped picks are NOT saved.`,
        { parse_mode: 'Markdown',
          reply_markup: { inline_keyboard: [
            [{ text: `▶ Continue ${curRef}`, callback_data: `trf:sw:keep:${busy.requestId}` }],
            [{ text: `🗑 Drop it — start ${newRef}`, callback_data: `trf:sw:go:${action}:${requestId}` }],
          ] } });
      return true;
    }
  }

  // Accept → open the dispatcher's bale picker anchored on the tapped card.
  // Dispatch applies only after bales are reviewed AND the load photo lands.
  if (action === 'acc') {
    await startDispatchPicker(bot, chatId, userId, row, query.message.message_id);
    return true;
  }

  // TRF-6: Received → photo gate. The receipt is applied by handleFile once
  // the mandatory photo/PDF arrives; nothing changes until then.
  if (action === 'rcv') {
    const st = transferService.receiptState(aj);
    // TRF-26 — `the remaining 1B + 13t` for a loose load.
    const rest = st.partial ? `the remaining ${unitsBt(aj) ? unitQty(aj, st.remaining) : `${st.remaining.length} bale(s)`}` : 'the received goods';
    await armDocGate(bot, chatId, userId, requestId, 'receive', {
      sealMessageId: query.message.message_id,
      sealText: `📦 *${shortTransferRef(requestId)}* — receipt pending 📸`,
      promptText: `📸 *Photo required — ${shortTransferRef(requestId)}*\n`
        + `Send a photo or PDF of ${rest} now to confirm receipt.\n`
        + `_Stock goes live at *${aj.to}* when it arrives._`,
      kb: [[{ text: '↩ Not now', callback_data: `trf:nn:${requestId}` }]],
    });
    return true;
  }

  // TRF-21 — only some of the load arrived: open the tick list anchored on
  // the tapped card. The receipt applies (for the ticked bales only) when
  // the photo lands; the rest stay in transit.
  if (action === 'rcvp') {
    // The tapped card may carry a ⬅ Back (opened from the 🛂 inbox or the
    // 📋 list); remember where it led so ↩ Not now restores the same card.
    const kb = ((query.message.reply_markup || {}).inline_keyboard || []).flat();
    const back = kb.find((b) => b && typeof b.text === 'string' && b.text.startsWith('⬅ Back') && b.callback_data);
    await startReceivePicker(bot, chatId, userId, row, query.message.message_id, back ? back.callback_data : null);
    return true;
  }

  // dec / rejc (rej goes through the confirm screen above)
  const res = await transferService.abort(requestId, userId);
  if (!res.ok) { await bot.sendMessage(chatId, `⚠️ ${res.message}`); return true; }
  const label = res.kind === 'declined' ? 'declined ❌' : 'rejected ❌';
  await ensureLineBales(aj); // TRF-12 — per-row numbers on the rejection record
  // TRF-INT1 — a revert that flipped fewer rows than dispatch logged is
  // surfaced, never silent (sheet touched outside the pipeline).
  const mmNote = res.mismatch
    ? `\n⚠️ _Records only partially reverted (${res.mismatch.expected
      ? `${transferUnits.qtyText(res.mismatch.flipped, { empty: '0B' })} of ${transferUnits.qtyText(res.mismatch.expected, { empty: '0B' })}`
      : `${res.mismatch.flippedBales}/${res.mismatch.expectedBales} bales`} matched) — admins should check the AuditLog._`
    : '';
  // TRF-21 — after a partial delivery the reject sends back only the rest.
  // TRF-26 — a loose load says what went home and what stayed in B + t.
  const btAbort = unitsBt(aj);
  const keptNote = res.kept && res.kept.length
    ? ` ${btAbort ? unitQty(aj, res.kept) : `${res.kept.length} bale(s)`} received earlier stay at *${aj.to}*.` : '';
  const revertedWord = btAbort ? `${unitQty(aj, res.returned || [])} reverted`
    : res.kept && res.kept.length
      ? `${(res.returned || []).length} bale(s) reverted` : 'bales reverted';
  const card = res.kind === 'declined'
    ? `❌ *${shortTransferRef(requestId)} declined* — nothing was moved.\n${headOf(aj)}\n${linesBlock(aj.lines)}`
    : fitBales((o) => `❌ *${shortTransferRef(requestId)} rejected* — ${revertedWord} to *${aj.from}*.${keptNote}\n${headOf(aj)}\n${dispatchedBlock(aj, { ...o, chip: false })}${mmNote}`);
  await bot.editMessageText(card, {
    chat_id: chatId, message_id: query.message.message_id, parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] },
  }).catch(() => {});
  await notifyAdmins(bot, requestId, aj, label, userId);
  await notifyRequester(bot, row, requestId, aj, label, userId);
  // TRF-25 — the receiver told at Send that the goods were coming hears they are not.
  if (res.kind === 'declined') await notifyHeadsUpReceiver(bot, row, requestId, aj, label, userId);
  return true;
}

/* ── dispatcher bale picker (session-backed, anchored on the DM card) ───── */

/**
 * Open the bale picker after the dispatcher accepts. TRF-15: every line
 * starts UNTICKED — the dispatcher ticks exactly the bales physically
 * loaded; the bot never pre-selects, auto-fills, or skips a line. A typed
 * order's numbers appear as 📌 Ordered guidance only. Anchored on the
 * tapped card so everything edits in place.
 */
async function startDispatchPicker(bot, chatId, userId, row, messageId, opts = {}) {
  const aj = row.actionJSON;
  // TRF-26 (spec 5g) — a row that carries loose thans is always picked in
  // complete bales and loose thans; a row raised with B + t is picked so
  // while the valve is on. Every other row keeps today's picker untouched.
  // EDB-4 (review) — a picker that is read AGAIN keeps the form it was opened
  // in: the valve switched meanwhile must not turn one picker into the other
  // (their ticks do not carry over).
  const bt = opts.keep ? !!opts.keep.bt
    : (transferUnits.carriesLoose(aj) || (aj.unitMode === 'bt' && await looseThansOn()));
  if (bt) {
    await startDispatchPickerBt(bot, chatId, userId, row, messageId, opts);
    return;
  }
  const inv = await availableInventory();
  const pl = (aj.lines || []).map((l) => {
    const cands = transferService.availableBales(inv, aj.from, l.design, l.shade);
    // TRF-15 (owner rule, 02-Aug) — the bot NEVER selects bales. Every line
    // opens unticked and the dispatcher ticks exactly what is physically
    // loaded; a typed order's numbers are shown as guidance (📌 Ordered),
    // never pre-applied. FIFO pre-selection and auto-fill are gone — they
    // logged neighbouring numbers while the truck carried the ordered ones.
    const wanted = Array.isArray(l.bales) && l.bales.length ? l.bales.map(String) : null;
    const missing = wanted ? wanted.filter((p) => !cands.includes(p)) : [];
    return {
      design: l.design, shade: l.shade, qty: l.qty,
      cands, wanted, missing,
      sel: [],
      choice: true, // every line must be seen and ticked by a human
    };
  });
  // EDB-3 — a bale named by a waiting bale switch cannot leave the store
  // until an admin has decided the switch. Read once, when the picker opens,
  // so the dispatcher sees it BEFORE the truck is loaded (the dispatch itself
  // asks again when it is sent, and refuses the whole load).
  const held = opts.held || await require('../services/baleSwitch').frozenNumbers(aj.from).catch(() => ({}));
  // EDB-4 — a picker that is read AGAIN (heldTap): the ticks that still stand
  // are kept, and nothing is written over a tap that came meanwhile.
  if (opts.keep) {
    if (sessionStore.get(userId) !== opts.keep) return;
    carryTicks(opts.keep, pl, held);
  }
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: 'dispatch_pick',
    requestId: row.requestId, from: aj.from, to: aj.to, held,
    ...revOf(opts.keep),
    // TRF-16 — the date the goods physically leave the store. Defaults to
    // today, so the common case costs no taps; the dispatcher changes it
    // when he is logging a load that left earlier.
    leftOn: (opts.keep && opts.keep.leftOn) || dateCalendar.lagosISO(0),
    pl, idx: 0, flowMessageId: messageId || null,
    ttlMs: 30 * 60 * 1000, // physical bale picking — outlasts the default TTL
    ...(opts.note ? { _note: opts.note } : {}),
  });
  const first = pl.findIndex((p) => p.choice);
  if (first === -1) { await showDispatchConfirm(bot, chatId, userId); return; }
  const session = sessionStore.get(userId);
  session.idx = opts.keep && pl[opts.keep.idx] ? opts.keep.idx : first; sessionStore.set(userId, session);
  await showBalePicker(bot, chatId, userId);
}

/**
 * EDB-4 (review) — the lists of a picker are read once; a picker that is read
 * AGAIN (heldTap) is another revision. Its chips carry the revision, so a tap
 * of a chip drawn from the earlier lists (a second tap that arrives late, a
 * second device) is refused instead of being resolved, by its position,
 * against the new lists. A picker never read again has none: its callbacks
 * are exactly what they always were.
 */
function revOf(keep) {
  return keep ? { _rev: (keep._rev || 0) + 1 } : {};
}
/** The revision as a callback tail: '' for a picker never read again, else `r<n>`. */
function revTag(session) {
  return session && session._rev ? `r${session._rev}` : '';
}

/** EDB-4 — the ticks of a picker that is read again: a bale still offered on the same line, and not held now, keeps its tick. */
function carryTicks(old, pl, held) {
  const isHeld = (n) => !!require('../services/baleSwitch').heldRef(held, n);
  (old.pl || []).forEach((was, i) => {
    const now = pl[i];
    if (!now || now.design !== was.design || !sameShade(now.shade, was.shade)) return;
    now.sel = (was.sel || []).filter((p) => now.cands.includes(p) && !isHeld(p));
  });
}

/**
 * EDB-4 — the same for the B + t picker. A complete bale keeps its tick while
 * it is still a complete bale of the line; a loose than while the same row is
 * still a loose than of the same bale number. Everything else is unticked: an
 * approved bale switch or sale correction has changed what those bales are.
 */
function carryTicksBt(old, pl, held) {
  const isHeld = (n) => !!require('../services/baleSwitch').heldRef(held, n);
  const looseOf = (line) => {
    const m = new Map();
    (line.ob || []).forEach((o) => o.rows.forEach((r) => m.set(String(r.r), `${o.n}|${r.u || ''}`)));
    return m;
  };
  (old.pl || []).forEach((was, i) => {
    const now = pl[i];
    if (!now || now.design !== was.design || !sameShade(now.shade, was.shade)) return;
    // A bale that is held now keeps no tick (the dispatch would refuse the load).
    const keys = new Set(now.cb.filter((c) => !isHeld(c.n)).map((c) => c.key));
    now.selB = (was.selB || []).filter((k) => keys.has(k));
    const live = looseOf({ ob: (now.ob || []).filter((o) => !isHeld(o.n)) });
    const before = looseOf(was);
    now.selT = (was.selT || []).filter((k) => live.has(k) && live.get(k) === before.get(k));
    now.cPage = was.cPage || 0;
    now.oPage = was.oPage || 0;
  });
}

function nextChoiceIdx(session, fromIdx) {
  for (let i = fromIdx + 1; i < session.pl.length; i += 1) if (session.pl[i].choice) return i;
  return -1;
}
function prevChoiceIdx(session, fromIdx) {
  for (let i = fromIdx - 1; i >= 0; i -= 1) if (session.pl[i].choice) return i;
  return -1;
}

// TRF-7 — bale-number search inside the picker. The chip grid is capped so
// big warehouses don't render 60+ buttons; 🔎 finds any bale by typing part
// of its number (Telegram bots can't filter per keystroke — each sent
// message returns instant checkbox matches).
const BALE_CHIPS_MAX = 21;
const SEARCH_MIN = 7;

/** Render the current line's bale-picker screen. */
async function showBalePicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (session.bt) { await showBalePickerBt(bot, chatId, userId); return; } // TRF-26
  const line = session.pl[session.idx];
  const selSet = new Set(line.sel);
  const visible = line.cands.slice(0, BALE_CHIPS_MAX);
  // EDB-4 (review) — a chip of a picker that was read again names its revision.
  const legacyTag = session._rev ? `:r${session._rev}` : '';
  const chips = visible.map((pkg, i) => ({
    text: `${selSet.has(pkg) ? '✅ ' : heldBy(session, pkg) ? '🔒 ' : ''}${pkg}`, callback_data: `trf:bl:t:${i}${legacyTag}`,
  }));
  const rows = chunk(chips, 3);
  if (line.cands.length >= SEARCH_MIN) {
    rows.push([{ text: '🔎 Search bale #', callback_data: 'trf:bl:sr' }]);
  }
  rows.push([{ text: nextChoiceIdx(session, session.idx) === -1 ? '✅ Review' : '➡ Next', callback_data: 'trf:bl:nx' }]);
  if (prevChoiceIdx(session, session.idx) !== -1) {
    rows.push([{ text: '◀ Prev line', callback_data: 'trf:bl:pv' }]);
  }
  // TRF-15 — no "Auto-pick remaining": the bot never selects bales.
  // Non-destructive exit: Decline aborts the whole transfer and pings the
  // admins, so an accidental tap used to be unrecoverable. "Not now" just
  // parks the request back on the dispatcher's card (My Tasks re-entry).
  rows.push([{ text: '↩ Not now', callback_data: `trf:bl:nn:${session.requestId}` }]);
  rows.push([{ text: '❌ Decline', callback_data: `trf:dec:${session.requestId}` }]);
  const moreNote = line.cands.length > visible.length
    ? `\n_Showing first ${visible.length} of ${line.cands.length} — 🔎 search finds any bale number._`
    : '';
  // TRF-14 — show what the order ASKED for, and flag any requested bale
  // that is no longer available on this shelf.
  const orderedNote = line.wanted
    ? `\n📌 Ordered: *${line.wanted.join(', ')}*`
      + (line.missing.length ? `\n⚠️ _${line.missing.join(', ')} not available here — pick a replacement._` : '')
    : '';
  const reread = session._note ? `\n${session._note}` : '';
  await render(bot, chatId, userId,
    `🚚 *${session.requestId}* — line ${session.idx + 1} of ${session.pl.length}\n`
    + `${line.design} · ${shadeLabel(line.shade)} — pick ${line.qty} bale(s)   _(${line.cands.length} in stock)_\n`
    + `Selected: *${line.sel.length}/${line.qty}*${orderedNote}${heldNote(session, line.cands)}${reread}${moreNote}`,
    rows);
  if (reread) dropNote(userId);
}

/**
 * EDB-4 — the one-time line of a picker that was read again is shown once:
 * dropped when the card that carried it WAS drawn (a draw that fails keeps
 * it for the next one). In place, on the stored session.
 */
function dropNote(userId) {
  const s = sessionStore.get(userId);
  if (s && s._note) delete s._note;
}

/** EDB-3 — the waiting bale switch (or, EDB-4, sale correction) that holds this bale in the picker's store ('' = none). */
function heldBy(session, pkg) {
  return require('../services/baleSwitch').heldRef(session && session.held, pkg);
}

/**
 * EDB-3 / EDB-4 (review) — a tap on a bale the picker drew as held. Not a
 * held bale: false, the tap goes on as any other. Otherwise true, the tap is
 * finished, and the holds are read once more, strictly (a read that fails
 * lifts nothing; a tap handled meanwhile is not written over).
 *
 * Nothing was decided since the picker was drawn: the fresh holds are kept
 * (new ones show on the next draw) and the tap does nothing.
 *
 * A request that held ANY bale here was decided, whether or not it is the
 * one tapped: an approved one has changed what the bales are (a bale switch
 * exchanges two numbers, a sale correction moves the sold thans to the other
 * bale), so the lists this picker was drawn from are out of date, for every
 * chip of it. A tick on a chip the person still sees would load a bale that
 * is not what the chip says; the dispatch would then refuse the load and
 * advise to decline the transfer. So the picker is read again from the
 * stock: the ticks that still stand are kept, NOTHING is ticked by this tap
 * (rule 2), the new chips carry a new revision (a late tap of an old chip is
 * refused), and one line says what happened. Until the new picker is stored
 * nothing is written. "A bale here" is a bale of this picker's own lists: a
 * request decided elsewhere in the store changes nothing on this screen.
 */
async function heldTap(bot, chatId, userId, session, pkg) {
  if (!heldBy(session, pkg)) return false;
  const sw = require('../services/baleSwitch');
  let fresh;
  try {
    fresh = await sw.frozenNumbers(session.from, { strict: true });
  } catch (_) {
    return true;
  }
  // The read took a moment. A tap handled meanwhile (❌ Cancel, the next
  // line, the confirm step) has replaced or cleared the session.
  if (sessionStore.get(userId) !== session) return true;
  const was = session.held || {};
  const decided = [...new Set(pickerNumbers(session)
    .map((n) => [sw.heldRef(was, n), sw.heldRef(fresh, n)])
    .filter(([before, now]) => before && before !== now)
    .map(([before]) => before))];
  if (!decided.length) {
    // Still held, all of them. Holds that came since show on the next draw.
    session.held = fresh;
    sessionStore.set(userId, session);
    return true;
  }
  let row;
  try { row = await transferService.findTransfer(session.requestId); } catch (_) { return true; }
  if (sessionStore.get(userId) !== session) return true;
  // The transfer is no longer waiting for its load: its own guards answer the next tap.
  if (!row || row.status !== 'pending' || row.actionJSON.stage !== 'requested') return true;
  try {
    await startDispatchPicker(bot, chatId, userId, row, session.flowMessageId, {
      keep: session,
      held: fresh,
      note: `🔓 ${mdEscape(`${decided.join(', ')} ${decided.length === 1 ? 'was' : 'were'} decided: the bales here were read again. Check what is ticked.`)}`,
    });
  } catch (_) {
    // The stock could not be read: nothing was stored, the hold stays on the
    // screen and the next tap asks again. Or the new picker IS stored and
    // only its card could not be drawn: the chips the person still sees are
    // of the earlier revision, so his next tap is answered and draws the
    // card (redrawPicker), with its one-time line (kept until it is drawn).
  }
  return true;
}

/** Every bale number a picker lists, on all its lines (the legacy form's candidates; complete and opened bales of the B + t form). */
function pickerNumbers(session) {
  const out = [];
  for (const p of (session && session.pl) || []) {
    for (const n of p.cands || []) out.push(n);
    for (const c of p.cb || []) out.push(c.n);
    for (const o of p.ob || []) out.push(o.n);
  }
  return out;
}

/** EDB-3 — one line under a picker that lists a held bale: which, why, until when. */
function heldNote(session, pkgs) {
  const list = (pkgs || []).filter((p) => heldBy(session, p));
  if (!list.length) return '';
  const refs = [...new Set(list.map((p) => heldBy(session, p)))];
  // EDB-4 — a bale switch or a sale correction holds a bale: say which.
  const kinds = [...new Set(list.map((p) => require('../services/baleSwitch').heldWords(session.held, p).what))];
  if (kinds.length > 1) {
    return `\n🔒 ${mdEscape(`${list.join(', ')}: held by requests that wait for an admin (${refs.join(', ')}). They cannot be loaded until those are decided.`)}`;
  }
  const w = require('../services/baleSwitch').heldWords(session.held, list[0]);
  return `\n🔒 ${mdEscape(`${list.join(', ')}: in ${w.what} that waits for an admin (${refs.join(', ')}). It cannot be loaded until ${w.short} is decided.`)}`;
}

/* ── TRF-26: the warehouse person's picker in complete bales + loose thans ── */

// Spec 3.3 / 5d. Complete bales are chips (`📦 8801`), 21 a page; opened
// bales are rows (`🧵 8803 · 4 thans` + `➡️` to open it), 8 a page; the
// thans of one opened bale, 24 a page. Indexes in callback data always point
// into the WHOLE lists the session keeps (never a page, never `_matches`).
const BT_CHIPS_PAGE = 21;
const BT_OPENED_PAGE = 8;
const BT_THANS_PAGE = 24;

const intOf = (v) => Math.max(0, parseInt(v, 10) || 0);
const thansWord = (n) => `${n} than${n === 1 ? '' : 's'}`;

/** TRF-26 — `0B + 0t` until something is loaded, then `2B`, `6t`, `1B + 4t`. */
function loadedText(c) {
  return c.bales + c.thans ? transferUnits.qtyText(c) : '0B + 0t';
}

/** TRF-26 — what one line has loaded: `{bales, thans, baleThans}`. */
function lineLoad(p) {
  const keys = new Set(p.selB);
  const baleThans = p.cb.filter((c) => keys.has(c.key)).reduce((s, c) => s + c.thans, 0);
  return { bales: p.selB.length, thans: p.selT.length, baleThans };
}

/** TRF-26 — the thans of opened bale `ob` this line has loaded. */
function openedLoaded(p, ob) {
  const sel = new Set(p.selT);
  return ob.rows.filter((r) => sel.has(String(r.r))).length;
}

/**
 * TRF-26 (spec 5g) — the picker of a row raised with B + t. Per line, the
 * store's complete bales and opened bales of that design and shade, judged
 * on EVERY row of the sheet (transferUnits.holdingOf). Nothing is ticked:
 * the warehouse person loads what he physically loads (rule 2); the order
 * is a guide (option A), so nothing caps his load but the store.
 */
async function startDispatchPickerBt(bot, chatId, userId, row, messageId, opts = {}) {
  const aj = row.actionJSON;
  const all = await inventoryRepository.getAll();
  const lowWh = (v) => String(v == null ? '' : v).trim().toLowerCase();
  // Review B6 — the whole-sheet roster is built ONCE for every line.
  const roster = transferUnits.rosterOf(all);
  const inStoreOf = (key) => (roster.get(key) || []).filter((r) => String(r.status || '').trim().toLowerCase() === 'available'
    && lowWh(r.warehouse) === lowWh(aj.from)).length;
  const pl = (aj.lines || []).map((l) => {
    const h = transferUnits.holdingOf(all, aj.from, l.design, l.shade, { roster });
    const cb = h.complete.map((c) => ({ n: c.n, c: c.c, key: c.key, thans: c.thans, mixed: !!c.mixed }));
    // TRF-26 (review, A5) — `inBale`: every than of the bale left in the
    // store, all shades, so a two-shade bale's screen can say both counts.
    const ob = h.opened.map((o) => ({
      n: o.n, c: o.c, key: o.key, rows: o.rows.map((r) => ({ r: r.r, u: r.u, th: r.th, y: r.y })),
      inBale: inStoreOf(o.key),
    }));
    const pins = Array.isArray(l.bales) ? l.bales.map(String) : [];
    const loosePins = Array.isArray(l.looseFrom) ? l.looseFrom.map((x) => ({ n: String(x.packageNo), thans: intOf(x.thans) })) : [];
    const numKey = require('../services/stockImportService').baleKey;
    const hasNum = (list, n) => list.some((x) => numKey(x.n) === numKey(n));
    return {
      design: l.design, shade: l.shade, shadeName: l.shadeName || '',
      qty: intOf(l.qty), thans: intOf(l.thans),
      cb, ob, unnumbered: h.unnumbered,
      pins, loosePins,
      missing: [...pins.filter((n) => !hasNum(cb, n)), ...loosePins.map((x) => x.n).filter((n) => !hasNum(ob, n))],
      selB: [], selT: [],
      cPage: 0, oPage: 0,
      choice: true, // every line is seen and ticked by a human
    };
  });
  // EDB-3 — a bale named by a waiting bale switch cannot leave the store.
  const held = opts.held || await require('../services/baleSwitch').frozenNumbers(aj.from).catch(() => ({}));
  // EDB-4 — a picker that is read AGAIN (heldTap): the ticks that still stand
  // are kept, and nothing is written over a tap that came meanwhile.
  if (opts.keep) {
    if (sessionStore.get(userId) !== opts.keep) return;
    carryTicksBt(opts.keep, pl, held);
  }
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: 'dispatch_pick', bt: true,
    requestId: row.requestId, from: aj.from, to: aj.to, held,
    ...revOf(opts.keep),
    leftOn: (opts.keep && opts.keep.leftOn) || dateCalendar.lagosISO(0),
    pl, idx: opts.keep && pl[opts.keep.idx] ? opts.keep.idx : 0, flowMessageId: messageId || null,
    ttlMs: 30 * 60 * 1000,
    ...(opts.note ? { _note: opts.note } : {}),
  });
  if (!pl.length) { await showDispatchConfirm(bot, chatId, userId); return; }
  await showBalePicker(bot, chatId, userId);
}

/** TRF-26 — the header of a line (spec 3.3, word for word) and its notes. */
function btLineHead(session, line) {
  const order = { bales: line.qty, thans: line.thans };
  const inStore = { bales: line.cb.length, thans: line.ob.reduce((s, o) => s + o.rows.length, 0) };
  const out = [
    `🚚 ${transferPurpose.bold(shortTransferRef(session.requestId))} — line ${session.idx + 1} of ${session.pl.length}`,
    `${transferPurpose.md(line.design)} · ${transferPurpose.md(transferUnits.shadeText(line))}`,
    `Ordered ${transferUnits.qtyText(order, { empty: '0B' })} · in store ${transferUnits.qtyText(inStore, { empty: '0B' })}`,
    `Loaded: ${loadedText(lineLoad(line))}`,
    '📦 complete bale · 🧵 loose thans',
  ];
  // TRF-14 — a typed order's numbers are guidance only, never pre-ticked.
  const pins = [...line.pins.map(transferPurpose.md), ...line.loosePins.map((x) => `${transferPurpose.md(x.n)} (${x.thans}t)`)];
  if (pins.length) out.push(`📌 Ordered: ${pins.join(' · ')}`);
  if (line.missing.length) out.push(`⚠️ ${transferPurpose.md(line.missing.join(', '))} ${line.missing.length === 1 ? 'is' : 'are'} not here`);
  const mixed = line.cb.filter((c) => c.mixed).map((c) => c.n);
  if (mixed.length) out.push(`ℹ️ ${transferPurpose.md(`${mixed.join(', ')} also ${mixed.length === 1 ? 'holds' : 'hold'} other shades: ${mixed.length === 1 ? 'it travels' : 'they travel'} whole.`)}`);
  return out;
}

/** TRF-26 — spec 3.3: one line of the load in complete bales and loose thans. */
async function showBalePickerBt(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const line = session.pl[session.idx];
  // The line every tap names, with the picker's revision once it was read again.
  const L = `${session.idx}${revTag(session)}`;
  const text = btLineHead(session, line);
  const rows = [];
  const keys = new Set(line.selB);
  // TRF-26 (review, A5) — a complete bale of two shades loaded on ANOTHER
  // line is drawn so here: it travels once, and a tap here changes nothing.
  const elsewhere = otherLineOf(session, line);
  const pgC = listPager.paginate(line.cb, line.cPage, BT_CHIPS_PAGE);
  line.cPage = pgC.page;
  // TRF-26 (review, A1) — every tap names the line it was drawn for: after
  // auto-advance a repeated or late tap must never land on the next line.
  rows.push(...chunk(pgC.items.map((c, i) => ({
    text: keys.has(c.key) ? `✅ 📦 ${c.n}`
      : elsewhere.has(c.key) ? `☑️ 📦 ${c.n} · line ${elsewhere.get(c.key) + 1}`
        : `${heldBy(session, c.n) ? '🔒' : '⬜'} 📦 ${c.n}`,
    callback_data: `trf:bl:c:${L}:${pgC.start + i}`,
  })), 3));
  const navC = listPager.navRow(pgC, (n) => `trf:bl:cp:${L}:${n}`);
  if (navC.length) { rows.push(navC); text.push(`📦 ${listPager.pageLine(pgC)}`); }
  if (line.ob.length) {
    const total = line.ob.reduce((s, o) => s + o.rows.length, 0);
    const free = line.ob.filter((o) => !heldBy(session, o.n)).reduce((s, o) => s + o.rows.length, 0);
    const got = line.selT.length;
    // TRF-26 (review, A4) — the chip names what ONE tap can load: thans of a
    // bale a waiting switch holds are not loaded by it, and it says so.
    const state = !free ? '🔒' : got && got >= free ? '✅' : got ? '◪' : '⬜';
    const label = !free ? `🔒 🧵 ${total} loose than${total === 1 ? '' : 's'} held`
      : `${state} 🧵 All ${free} loose than${free === 1 ? '' : 's'}${free < total ? ` · ${total - free} held` : ''}`;
    rows.push([{ text: label, callback_data: `trf:bl:la:${L}` }]);
    const pgO = listPager.paginate(line.ob, line.oPage, BT_OPENED_PAGE);
    line.oPage = pgO.page;
    pgO.items.forEach((o, i) => {
      const k = openedLoaded(line, o);
      const mark = k && k === o.rows.length ? '✅' : k ? '◪' : heldBy(session, o.n) ? '🔒' : '⬜';
      rows.push([
        { text: `${mark} 🧵 ${o.n} · ${thansWord(o.rows.length)}`, callback_data: `trf:bl:o:${L}:${pgO.start + i}` },
        { text: '➡️', callback_data: `trf:bl:od:${L}:${pgO.start + i}` },
      ]);
    });
    const navO = listPager.navRow(pgO, (n) => `trf:bl:op:${L}:${n}`);
    if (navO.length) { rows.push(navO); text.push(`🧵 ${listPager.pageLine(pgO)}`); }
  }
  if (line.unnumbered) text.push(`ℹ️ ${line.unnumbered === 1 ? '1 than without a bale number is' : `${line.unnumbered} thans without a bale number are`} not offered.`);
  // EDB-4 — the one-time line of a picker that was read again (dropped once drawn).
  const reread = session._note ? `\n${session._note}` : '';
  sessionStore.set(userId, session);
  if (line.cb.length + line.ob.length >= SEARCH_MIN) rows.push([{ text: '🔎 Search bale #', callback_data: `trf:bl:sr:${L}` }]);
  rows.push([{ text: nextChoiceIdx(session, session.idx) === -1 ? '✅ Review' : '➡ Next', callback_data: `trf:bl:nx:${L}` }]);
  if (prevChoiceIdx(session, session.idx) !== -1) rows.push([{ text: '◀ Prev line', callback_data: `trf:bl:pv:${L}` }]);
  rows.push([{ text: '↩ Not now', callback_data: `trf:bl:nn:${session.requestId}` },
    { text: '❌ Decline', callback_data: `trf:dec:${session.requestId}` }]);
  await render(bot, chatId, userId,
    `${text.join('\n')}${heldNote(session, [...line.cb.map((c) => c.n), ...line.ob.map((o) => o.n)])}${reread}`, rows);
  if (reread) dropNote(userId);
}

/**
 * TRF-26 (review, A5) — the complete bales of `line` that another line has
 * loaded (a bale of two shades is listed under both): key → that line's index.
 */
function otherLineOf(session, line) {
  const out = new Map();
  session.pl.forEach((p, k) => {
    if (p === line) return;
    for (const key of p.selB) if (!out.has(key)) out.set(key, k);
  });
  return out;
}

/** TRF-26 — spec 3.3: the thans of one opened bale, ticked one by one. */
async function showOpenBale(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const line = session.pl[session.idx];
  const ob = line.ob[session._ob];
  if (!ob) { session.step = 'dispatch_pick'; sessionStore.set(userId, session); await showBalePickerBt(bot, chatId, userId); return; }
  session.step = 'dispatch_open';
  const sel = new Set(line.selT);
  const pg = listPager.paginate(ob.rows, session._otPage, BT_THANS_PAGE);
  session._otPage = pg.page;
  sessionStore.set(userId, session);
  // TRF-26 (review, A1) — the screen's taps name the line AND the bale.
  const at = `${session.idx}.${session._ob}${revTag(session)}`;
  const isHeld = !!heldBy(session, ob.n);
  const yards = (y) => (Number(y) > 0 ? ` · ${Math.round(Number(y) * 100) / 100}y` : '');
  const rows = chunk(pg.items.map((r, i) => ({
    text: `${sel.has(String(r.r)) ? '☑️' : isHeld ? '🔒' : '⬜'} #${r.th || '?'}${yards(r.y)}`,
    callback_data: `trf:bl:ot:${at}:${pg.start + i}`,
  })), 2);
  const nav = listPager.navRow(pg, (n) => `trf:bl:otp:${at}:${n}`);
  if (nav.length) rows.push(nav);
  rows.push([{ text: `📦 Take all ${ob.rows.length}`, callback_data: `trf:bl:oa:${at}` }, { text: '🧹 Clear', callback_data: `trf:bl:oc:${at}` }]);
  rows.push([{ text: '⬅ Back', callback_data: `trf:bl:ob:${at}` }]);
  // TRF-26 (review, A5) — a bale whose thans have two shades: the count is
  // this line's shade, and the bale's own total is said beside it.
  const left = ob.inBale > ob.rows.length
    ? `${thansWord(ob.rows.length)} of ${transferPurpose.md(transferUnits.shadeText(line))} left (${ob.inBale} in the bale)`
    : `${thansWord(ob.rows.length)} left`;
  await render(bot, chatId, userId,
    `🧵 Bale ${transferPurpose.bold(ob.n)} · ${left}\n`
    + `Loaded: ${openedLoaded(line, ob)} of ${ob.rows.length}${listPager.pageSuffix(pg, '\n')}${heldNote(session, [ob.n])}`,
    rows);
}

/**
 * TRF-26 (D11) — after a tap that ADDED goods: when the line's load equals
 * its order, the next line opens by itself (or the review). True when it moved.
 */
async function advanceIfMet(bot, chatId, userId, session) {
  const line = session.pl[session.idx];
  if (!line || line.qty + line.thans <= 0) return false;
  if (line.selB.length !== line.qty || line.selT.length !== line.thans) return false;
  delete session._ob;
  session.step = 'dispatch_pick';
  const next = nextChoiceIdx(session, session.idx);
  if (next === -1) {
    sessionStore.set(userId, session);
    await showDispatchConfirm(bot, chatId, userId);
    return true;
  }
  session.idx = next;
  sessionStore.set(userId, session);
  await showBalePickerBt(bot, chatId, userId);
  return true;
}

/**
 * TRF-26 (review, A1) — the taps of the B + t picker. Every tap carries the
 * screen it was drawn for, as `trf:bl:<verb>:<at>[:<n>]`: `<at>` is the line
 * (`2`), the line and the opened bale (`2.5`, the opened-bale screen) or the
 * line and the search (`2s3`, a search result). A tap whose `<at>` is not
 * what is on screen now changes nothing (a double tap after auto-advance, a
 * tap from a second device, an older card). 1 = the verb carries a number.
 */
const BT_TAPS = Object.freeze({
  c: 1, cp: 1, op: 1, o: 1, la: 0, nx: 0, pv: 0, sr: 0, od: 1, m: 1, bks: 0, ot: 1, otp: 1, oa: 0, oc: 0, ob: 0,
});
const BT_TAP_STEPS = Object.freeze({
  c: ['dispatch_pick'], cp: ['dispatch_pick'], op: ['dispatch_pick'], o: ['dispatch_pick'], la: ['dispatch_pick'],
  nx: ['dispatch_pick'], pv: ['dispatch_pick'], sr: ['dispatch_pick', 'dispatch_search'],
  od: ['dispatch_pick', 'dispatch_search'], m: ['dispatch_search'], bks: ['dispatch_search'],
  ot: ['dispatch_open'], otp: ['dispatch_open'], oa: ['dispatch_open'], oc: ['dispatch_open'], ob: ['dispatch_open'],
});

/** What a tap of a chip drawn before the picker was read again is answered with. */
const REREAD_TOAST = 'The bales were read again — use the card on screen.';
const STALE_TOAST = 'That card is out of date — use the card on screen.';

/**
 * EDB-4 (review) — after such a tap the card of the picker AS IT IS NOW is
 * drawn when it never was: the new picker is stored before its card is
 * drawn, so a draw that failed leaves the earlier card on screen, and "the
 * card on screen" must then be put there.
 */
async function redrawPicker(bot, chatId, userId, session) {
  // The one-time line is dropped once its card was drawn: while it is still
  // owed, the card of the picker as it is now has never been on screen.
  if (!session || session.step !== 'dispatch_pick' || !session._note) return;
  try { await showBalePicker(bot, chatId, userId); } catch (_) { /* the next tap tries again */ }
}

/**
 * EDB-4 (review) — the same for the legacy picker: `trf:bl:t:<i>` and
 * `trf:bl:m:<j>` are resolved by position, and after a re-read they carry the
 * revision (`…:r<n>`). '' when the tap is for the lists on screen.
 */
function legacyRevToast(session, data) {
  const m = /^trf:bl:(t|m):(.*)$/.exec(String(data || ''));
  if (!m) return '';
  // Exactly `<i>` or `<i>:r<n>`: a tap in another shape (the B + t picker's
  // `m:0s3:2`, say, from an older message) is never read as a position.
  const at = /^\d{1,5}(?::r(\d{1,3}))?$/.exec(m[2]);
  if (!at) return STALE_TOAST;
  if (parseInt(at[1] || '0', 10) !== (session._rev || 0)) return REREAD_TOAST;
  // A chip ticks only on the screen it was drawn for: the grid (`t`) or the
  // search results (`m`). On the review, the date or the photo step it is a
  // late tap of a card that is no longer on screen.
  return session.step === (m[1] === 't' ? 'dispatch_pick' : 'dispatch_search') ? '' : STALE_TOAST;
}

/** `{verb, line, bale, search, rev, num}` of a picker tap; `{verb, stale:true}` for an untagged one; null when not ours. */
function parseBtTap(rest) {
  const parts = String(rest || '').split(':');
  const verb = parts[0];
  if (!Object.prototype.hasOwnProperty.call(BT_TAPS, verb)) return null;
  const withNum = BT_TAPS[verb] === 1;
  if (parts.length !== (withNum ? 3 : 2)) return { verb, stale: true };
  const at = /^(\d{1,3})(?:\.(\d{1,4})|s(\d{1,6}))?(?:r(\d{1,3}))?$/.exec(parts[1]);
  if (!at || (withNum && !/^\d{1,5}$/.test(parts[2]))) return { verb, stale: true };
  return {
    verb,
    line: parseInt(at[1], 10),
    bale: at[2] === undefined ? null : parseInt(at[2], 10),
    search: at[3] === undefined ? null : parseInt(at[3], 10),
    rev: at[4] === undefined ? 0 : parseInt(at[4], 10),
    num: withNum ? parseInt(parts[2], 10) : null,
  };
}

/**
 * TRF-26 (review, A1, A5) — the short answer to a picker tap that must change
 * nothing; '' when the tap is for the screen on display. Shown as the tap's
 * toast: the person learns why nothing happened.
 */
function btTapToast(session, rest) {
  const t = parseBtTap(rest);
  if (!t) return '';
  const onScreen = ['dispatch_pick', 'dispatch_search', 'dispatch_open'].includes(session.step);
  const where = session.step === 'dispatch_confirm' ? 'the review is on screen now'
    : onScreen ? `you are on line ${(session.idx || 0) + 1} now` : 'use the card on screen';
  if (t.stale) return 'That card is out of date — use the card on screen.';
  // EDB-4 (review) — a chip drawn before the picker was read again: its
  // position means another bale now.
  if (t.rev !== (session._rev || 0)) return REREAD_TOAST;
  if (t.line !== session.idx) return `That line is done — ${where}.`;
  if (!BT_TAP_STEPS[t.verb].includes(session.step)) {
    return session.step === 'dispatch_confirm' ? 'That line is done — the review is on screen now.'
      : 'That screen is closed — use the card on screen.';
  }
  if (t.bale !== null && t.bale !== session._ob) return 'That screen is closed — use the card on screen.';
  // A search result names its search (`m`, and `od` from the results); the
  // grid's ➡️ names none and is taken only while the grid is on screen.
  if (t.verb === 'od' && (t.search === null) !== (session.step === 'dispatch_pick')) return 'That screen is closed — use the card on screen.';
  if ((t.verb === 'm' || t.verb === 'od') && t.search !== null && t.search !== (session._qs || 0)) return 'Those results are out of date — use the ones on screen.';
  if (!['m', 'od'].includes(t.verb) && t.search !== null) return 'That card is out of date — use the card on screen.';
  if (t.verb === 'm' && t.search === null) return 'That card is out of date — use the card on screen.';
  // A5 — a complete bale of two shades travels once: it is unticked on the
  // line that loaded it, never moved from here.
  if (t.verb === 'c' || t.verb === 'm') {
    const line = session.pl[session.idx];
    const c = t.verb === 'c' ? line.cb[t.num] : line.cb[(session._matches || [])[t.num]];
    if (c && !line.selB.includes(c.key)) {
      const k = otherLineOf(session, line).get(c.key);
      if (k !== undefined) return `${c.n} is loaded on line ${k + 1} — untick it there first.`;
    }
  }
  return '';
}

/**
 * TRF-26 — the taps of the B + t picker (`trf:bl:<rest>`). Returns false when
 * `rest` is not one of them. The caller has already refused, with a toast,
 * every tap that was not drawn for the screen on display (btTapToast).
 * Indexes point into the session's whole lists; a held bale is asked about
 * again at the tap (a switch may have been decided).
 */
async function handlePickBt(bot, chatId, userId, session, rest) {
  const t = parseBtTap(rest);
  if (!t) return false;
  if (t.stale || btTapToast(session, rest)) return true;
  const line = session.pl[session.idx];
  const { verb, num } = t;
  // A held bale stays where it is; one that is free again has the picker read
  // again instead of a tick (heldTap). Either way the tap is finished.
  const blocked = (n) => heldTap(bot, chatId, userId, session, n);
  if (session.step === 'dispatch_open') {
    const ob = line.ob[session._ob];
    if (!ob) return true;
    if (verb === 'ot') {
      const r = ob.rows[num];
      if (!r) return true;
      const k = String(r.r);
      const at = line.selT.indexOf(k);
      if (at >= 0) { line.selT.splice(at, 1); sessionStore.set(userId, session); await showOpenBale(bot, chatId, userId); return true; }
      if (await blocked(ob.n)) return true;
      line.selT.push(k);
      sessionStore.set(userId, session);
      if (!(await advanceIfMet(bot, chatId, userId, session))) await showOpenBale(bot, chatId, userId);
      return true;
    }
    if (verb === 'otp') {
      session._otPage = num;
      sessionStore.set(userId, session);
      await showOpenBale(bot, chatId, userId);
      return true;
    }
    if (verb === 'oa') {
      if (await blocked(ob.n)) return true;
      const have = new Set(line.selT);
      ob.rows.forEach((r) => { if (!have.has(String(r.r))) line.selT.push(String(r.r)); });
      sessionStore.set(userId, session);
      if (!(await advanceIfMet(bot, chatId, userId, session))) await showOpenBale(bot, chatId, userId);
      return true;
    }
    if (verb === 'oc') {
      const mine = new Set(ob.rows.map((r) => String(r.r)));
      line.selT = line.selT.filter((k) => !mine.has(k));
      sessionStore.set(userId, session);
      await showOpenBale(bot, chatId, userId);
      return true;
    }
    // `ob` — ⬅ Back to the line.
    delete session._ob;
    session.step = 'dispatch_pick';
    sessionStore.set(userId, session);
    await showBalePickerBt(bot, chatId, userId);
    return true;
  }
  if (verb === 'od') {
    // Open an opened bale: from the line, and from a search result.
    if (!line.ob[num]) return true;
    session._ob = num;
    session._otPage = 0;
    sessionStore.set(userId, session);
    await showOpenBale(bot, chatId, userId);
    return true;
  }
  if (verb === 'sr') { await showBaleSearchPrompt(bot, chatId, userId); return true; }
  if (verb === 'bks') {
    session.step = 'dispatch_pick';
    sessionStore.set(userId, session);
    await showBalePickerBt(bot, chatId, userId);
    return true;
  }
  if (verb === 'nx') {
    const next = nextChoiceIdx(session, session.idx);
    if (next === -1) { await showDispatchConfirm(bot, chatId, userId); return true; }
    session.idx = next;
    sessionStore.set(userId, session);
    await showBalePickerBt(bot, chatId, userId);
    return true;
  }
  if (verb === 'pv') {
    const prev = prevChoiceIdx(session, session.idx);
    if (prev !== -1) { session.idx = prev; sessionStore.set(userId, session); await showBalePickerBt(bot, chatId, userId); }
    return true;
  }
  if (verb === 'm' || verb === 'c') {
    // A complete bale: from the grid, or found by the search.
    const c = verb === 'c' ? line.cb[num] : line.cb[(session._matches || [])[num]];
    if (!c) return true;
    const adding = !line.selB.includes(c.key);
    if (adding && await blocked(c.n)) return true;
    toggleComplete(session, line, c);
    sessionStore.set(userId, session);
    if (adding && await advanceIfMet(bot, chatId, userId, session)) return true;
    if (verb === 'm') await showBaleSearchResults(bot, chatId, userId);
    else await showBalePickerBt(bot, chatId, userId);
    return true;
  }
  if (verb === 'cp' || verb === 'op') {
    if (verb === 'cp') line.cPage = num; else line.oPage = num;
    sessionStore.set(userId, session);
    await showBalePickerBt(bot, chatId, userId);
    return true;
  }
  if (verb === 'la') {
    // Every loose than of the line, in one tap (D5); a second tap unticks
    // them all. A bale a waiting switch holds is skipped, and the card says so.
    const free = line.ob.filter((o) => !heldBy(session, o.n));
    const keys = free.flatMap((o) => o.rows.map((r) => String(r.r)));
    const have = new Set(line.selT);
    if (keys.length && keys.every((k) => have.has(k))) {
      line.selT = [];
      sessionStore.set(userId, session);
      await showBalePickerBt(bot, chatId, userId);
      return true;
    }
    keys.forEach((k) => { if (!have.has(k)) line.selT.push(k); });
    sessionStore.set(userId, session);
    if (keys.length && await advanceIfMet(bot, chatId, userId, session)) return true;
    await showBalePickerBt(bot, chatId, userId);
    return true;
  }
  // `o` — every than of one opened bale; a second tap unticks them.
  const ob = line.ob[num];
  if (!ob) return true;
  const mine = ob.rows.map((r) => String(r.r));
  const have = new Set(line.selT);
  if (mine.every((k) => have.has(k))) {
    const drop = new Set(mine);
    line.selT = line.selT.filter((k) => !drop.has(k));
    sessionStore.set(userId, session);
    await showBalePickerBt(bot, chatId, userId);
    return true;
  }
  if (await blocked(ob.n)) return true;
  mine.forEach((k) => { if (!have.has(k)) line.selT.push(k); });
  sessionStore.set(userId, session);
  if (!(await advanceIfMet(bot, chatId, userId, session))) await showBalePickerBt(bot, chatId, userId);
  return true;
}

/**
 * TRF-26 — tick / untick a complete bale on a line. A bale that also holds
 * another shade is listed under each of its shades; it travels once, so a
 * tick here takes it off any other line it was ticked on (his own tap).
 */
function toggleComplete(session, line, c) {
  const at = line.selB.indexOf(c.key);
  if (at >= 0) { line.selB.splice(at, 1); return; }
  for (const p of session.pl) if (p !== line) p.selB = p.selB.filter((k) => k !== c.key);
  line.selB.push(c.key);
}

/** TRF-26 — the v2 picks of the B + t picker (spec 5a); callback data never carried them. */
function picksOfBt(session) {
  return {
    v: 2,
    lines: (session.pl || []).map((p) => {
      const keys = new Set(p.selB);
      const sel = new Set(p.selT);
      return {
        b: p.cb.filter((c) => keys.has(c.key)).map((c) => ({ n: c.n, c: c.c })),
        t: p.ob.flatMap((o) => o.rows.filter((r) => sel.has(String(r.r)))
          .map((r) => ({ u: String(r.u || ''), r: Number(r.r) || 0, n: o.n, th: String(r.th == null ? '' : r.th), c: o.c }))),
      };
    }),
  };
}

/**
 * TRF-26 — one line of a load: ` • 9031-C / 3 - Gray: 2B (8801, 8802) + 8t  ⚠️ ordered 2B + 6t`.
 * Only complete bales are numbered (D6); `cap` per fitBalesAt.
 */
function btLoadLine(d, cap = Infinity) {
  const parts = [];
  const nums = numsWithin((d.bales || []).map((n) => transferPurpose.md(String(n))), cap);
  if (d.sent > 0) parts.push(`${d.sent}B${nums.text}`);
  if (d.thans > 0) parts.push(`${d.thans}t`);
  const diff = transferUnits.diffWords(d);
  return {
    text: ` • ${transferPurpose.md(d.design)} / ${transferPurpose.md(transferUnits.shadeText(d))}: ${parts.length ? parts.join(' + ') : 'nothing loaded'}${diff ? `  ${diff}` : ''}`,
    cut: nums.cut,
  };
}

/** TRF-26 — the picker's lines as dispatched-line shapes, for btLoadLine and totalLine. */
function pickedLoad(session) {
  return session.pl.map((p) => {
    const keys = new Set(p.selB);
    const ld = lineLoad(p);
    return {
      design: p.design, shade: p.shade, shadeName: p.shadeName,
      requested: p.qty, sent: ld.bales, bales: p.cb.filter((c) => keys.has(c.key)).map((c) => c.n),
      baleThans: ld.baleThans, reqThans: p.thans, thans: ld.thans,
    };
  });
}

/**
 * TRF-26 — what was left out of a load, and why. Review A2: in words true to
 * the reason and to the moment (`review` while a package waits for an admin,
 * `done` once stock moved, `refused` when nothing was recorded):
 * transferUnits.leftOutBales for complete bales, replayNotes for loose thans.
 */
function dropNotes(dropped, cap = Infinity, moment = 'review') {
  const out = transferUnits.leftOutBales(dropped, { moment, list: (ns) => balesWithin(ns, cap) }).map(transferPurpose.md);
  out.push(...transferUnits.replayNotes(dropped, { moment }).map(transferPurpose.md));
  return out;
}

/**
 * The words of a receive mismatch: today's `expected 3 bale(s), records
 * matched 2` for a legacy row. TRF-26 (review of step 1) — a units row
 * counts in B + t (`expected 2B + 3t, records matched 1B + 3t`) and names
 * the goods whose rows no longer carry their number.
 */
function mismatchWords(m, aj) {
  if (!m || !m.expected || !m.flipped) return `expected ${m.expectedBales} bale(s), records matched ${m.flippedBales}`;
  const q = (c) => transferUnits.qtyText(c, { empty: '0B' });
  const stale = [...new Set((m.stale || []).map((x) => String(x.unit)))];
  const tail = stale.length ? `; number changed on the road: ${transferPurpose.md(transferUnits.unitList(aj || {}, stale))}` : '';
  return `expected ${q(m.expected)}, records matched ${q(m.flipped)}${tail}`;
}

/** TRF-26 — `⚠️ The load differs from the order: …` for a load (logged or parked); '' when it does not. */
function loadDiff(aj, opts = {}) {
  const ds = (aj.dispatched || (aj.pendingDispatch || {}).dispatched || []);
  const differs = ds.some((d) => intOf(d.sent) !== intOf(d.requested) || intOf(d.thans) !== intOf(d.reqThans));
  return differs ? transferUnits.loadDiffLine({ ...aj, differs: true }, opts) : '';
}

/** TRF-7 — prompt for a partial bale number to search this line. */
async function showBaleSearchPrompt(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const line = session.pl[session.idx];
  session.step = 'dispatch_search';
  session._q = null;
  session._matches = [];
  sessionStore.set(userId, session);
  // TRF-26 — the B + t picker says what is loaded, never `n/qty`.
  const head = session.bt
    ? `🔎 *Search bale number* — ${transferPurpose.md(`${line.design} · ${transferUnits.shadeText(line)}`)}\nLoaded: ${loadedText(lineLoad(line))}`
    : `🔎 *Search bale number* — ${line.design} · ${shadeLabel(line.shade)}\nSelected: *${line.sel.length}/${line.qty}*`;
  // TRF-26 (review, A1) — a new search: older results stop answering.
  if (session.bt) { session._qs = (session._qs || 0) + 1; sessionStore.set(userId, session); }
  await render(bot, chatId, userId,
    `${head}\n\n`
    + 'Type part of the bale number (e.g. `58`) — matches appear as checkboxes.',
    [[{ text: '◀ Back to bales', callback_data: session.bt ? `trf:bl:bks:${session.idx}${revTag(session)}` : 'trf:bl:bks' }]]);
}

/**
 * TRF-26 — search results of the B + t picker: a complete bale is a
 * checkbox (`trf:bl:m:<i>`, `i` into `_matches`, which holds indexes into
 * `cb`); an opened bale is a row that opens it (`trf:bl:od:<j>`, `j` into `ob`).
 */
async function showBaleSearchResultsBt(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const line = session.pl[session.idx];
  const q = String(session._q || '').toLowerCase();
  const hit = (n) => String(n).toLowerCase().includes(q);
  const cIdx = line.cb.map((c, i) => (hit(c.n) ? i : -1)).filter((i) => i >= 0).slice(0, 24);
  const oIdx = line.ob.map((o, j) => (hit(o.n) ? j : -1)).filter((j) => j >= 0).slice(0, Math.max(0, 24 - cIdx.length));
  session._matches = cIdx;
  sessionStore.set(userId, session);
  const keys = new Set(line.selB);
  const elsewhere = otherLineOf(session, line);
  // TRF-26 (review, A1) — a result names its line and its search (and, once
  // the picker was read again, its revision: `2s3r1`).
  const L = session.idx;
  const S = `${session._qs || 0}${revTag(session)}`;
  const LR = `${L}${revTag(session)}`;
  const rows = chunk(cIdx.map((i, k) => {
    const c = line.cb[i];
    const text = keys.has(c.key) ? `✅ 📦 ${c.n}`
      : elsewhere.has(c.key) ? `☑️ 📦 ${c.n} · line ${elsewhere.get(c.key) + 1}`
        : `${heldBy(session, c.n) ? '🔒' : '⬜'} 📦 ${c.n}`;
    return { text, callback_data: `trf:bl:m:${L}s${S}:${k}` };
  }), 3);
  for (const j of oIdx) {
    const o = line.ob[j];
    const k = openedLoaded(line, o);
    const mark = k && k === o.rows.length ? '✅' : k ? '◪' : heldBy(session, o.n) ? '🔒' : '⬜';
    rows.push([{ text: `${mark} 🧵 ${o.n} · ${thansWord(o.rows.length)} ➡️`, callback_data: `trf:bl:od:${L}s${S}:${j}` }]);
  }
  let note = '';
  const count = cIdx.length + oIdx.length;
  if (!count) {
    const other = session.pl.findIndex((p, k) => k !== session.idx
      && [...p.cb, ...p.ob].some((x) => String(x.n).toLowerCase().includes(q)));
    note = other >= 0
      ? `\n_Not in this line — that bale is under ${session.pl[other].design}/${shadeWord(session.pl[other].shade)} (line ${other + 1})._`
      : await baleStateNote(q, session.from);
  }
  rows.push([
    { text: '🔄 New search', callback_data: `trf:bl:sr:${LR}` },
    { text: '◀ Back to bales', callback_data: `trf:bl:bks:${LR}` },
  ]);
  await render(bot, chatId, userId,
    `🔎 ${transferPurpose.bold(`"${session._q}"`)} — ${count} match(es) · ${transferPurpose.md(`${line.design}/${shadeWord(line.shade)}`)}\n`
    + `Loaded: ${loadedText(lineLoad(line))}${note}${heldNote(session, [...cIdx.map((i) => line.cb[i].n), ...oIdx.map((j) => line.ob[j].n)])}\n\nTap to tick / untick, ➡️ to open:`,
    rows);
}

/** TRF-7 — checkbox results for the current query; ticking adds to the dispatch. */
async function showBaleSearchResults(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (session.bt) { await showBaleSearchResultsBt(bot, chatId, userId); return; }
  const line = session.pl[session.idx];
  const q = String(session._q || '').toLowerCase();
  const matches = line.cands.filter((p) => String(p).toLowerCase().includes(q)).slice(0, 24);
  session._matches = matches;
  sessionStore.set(userId, session);
  const selSet = new Set(line.sel);
  const legacyTag = session._rev ? `:r${session._rev}` : '';
  const rows = chunk(matches.map((pkg, j) => ({
    text: `${selSet.has(pkg) ? '✅' : heldBy(session, pkg) ? '🔒' : '⬜'} ${pkg}`, callback_data: `trf:bl:m:${j}${legacyTag}`,
  })), 3);
  let note = '';
  if (!matches.length) {
    const other = session.pl.findIndex((p, k) => k !== session.idx
      && p.cands.some((c) => String(c).toLowerCase().includes(q)));
    note = other >= 0
      ? `\n_Not in this line — that bale is under ${session.pl[other].design}/${shadeWord(session.pl[other].shade)} (line ${other + 1})._`
      : await baleStateNote(q, session.from);
  }
  rows.push([
    { text: '🔄 New search', callback_data: 'trf:bl:sr' },
    { text: '◀ Back to bales', callback_data: 'trf:bl:bks' },
  ]);
  await render(bot, chatId, userId,
    `🔎 *"${session._q}"* — ${matches.length} match(es) · ${line.design}/${shadeWord(line.shade)}\n`
    + `Selected: *${line.sel.length}/${line.qty}*${note}${heldNote(session, matches)}\n\nTap to tick / untick:`,
    rows);
}

/**
 * TRF-INT2 (owner rule 2) — a searched bale that can't be dispatched gets a
 * DEFINITE reason, above all when it is already on the road. Best-effort:
 * falls back to the old generic line if the sheet is unreadable.
 */
async function baleStateNote(q, fromWarehouse) {
  const generic = '\n_No available bale matches — it may be sold, already in transit, or in another warehouse._';
  try {
    const needle = String(q).toLowerCase();
    const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
    const rows = (await inventoryRepository.getAll())
      .filter((r) => String(r.packageNo).toLowerCase().includes(needle));
    if (!rows.length) return '\n🚫 _No bale with that number exists in the records._';
    const inTransit = rows.find((r) => r.status === 'in_transit');
    if (inTransit) {
      return `\n🚫 *${inTransit.packageNo} is IN TRANSIT* (${inTransit.design}, headed to ${inTransit.warehouse}) — a bale on the road cannot be dispatched again until it is received or the transfer is rejected.`;
    }
    const elsewhere = rows.find((r) => r.status === 'available' && low(r.warehouse) !== low(fromWarehouse));
    if (elsewhere) {
      return `\n🚫 *${elsewhere.packageNo} is at ${elsewhere.warehouse}* (${elsewhere.design}) — not in ${fromWarehouse}.`;
    }
    const sold = rows.find((r) => r.status === 'sold');
    if (sold) {
      return `\n🚫 *${sold.packageNo} is SOLD*${sold.soldTo ? ` (to ${sold.soldTo})` : ''} — nothing left to dispatch.`;
    }
    return generic;
  } catch (_) { return generic; }
}

/**
 * TRF-7 — free-text hook for the bale search step (routed by the
 * controller's text dispatcher when step === 'dispatch_search').
 * @returns {Promise<boolean>} true when consumed.
 */
async function handleText(bot, msg) {
  const userId = String(msg.from.id);
  const chatId = msg.chat.id;
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) return false;
  if (session.step === 'dispatch_date') {
    const q = String(msg.text || '').trim();
    if (!q || q.length > 30) return false;
    const { normalizeSalesDate } = require('../utils/dates');
    const iso = normalizeSalesDate(q);
    if (iso && dateCalendar.checkRange(iso, DATE_MAX_DAYS_BACK).ok) {
      await showDepartureCalendar(bot, msg.chat.id, userId, iso.slice(0, 7), {
        highlight: iso,
        note: `You typed *${fmtDate(iso)}* — confirm it with a TAP:`,
      });
      return true;
    }
    await showDepartureCalendar(bot, msg.chat.id, userId, dateCalendar.lagosISO(0).slice(0, 7), {
      note: iso
        ? `⚠️ ${fmtDate(iso)} is out of range (no future, max ${DATE_MAX_DAYS_BACK} days back) — tap a valid day:`
        : `⚠️ Could not read that as a date — tap the day instead:`,
    });
    return true;
  }
  // TRF-22 / TRF-24 — the admin's typed reason for cancelling a receipt.
  if (session.step === 'receipt_sendback') {
    const reason = String(msg.text || '').trim().replace(/\s+/g, ' ');
    if (reason.length < 3 || reason.length > 120) {
      await bot.sendMessage(chatId, '✍️ The reason must be 3 to 120 characters — reply again.').catch(() => {});
      return true;
    }
    await completeSendBack(bot, chatId, userId, session, reason);
    return true;
  }
  if (session.step !== 'dispatch_search') return false;
  const q = String(msg.text || '').trim();
  if (!q) return true;
  session._q = q;
  if (session.bt) session._qs = (session._qs || 0) + 1; // TRF-26 (review, A1) — older results stop answering
  sessionStore.set(userId, session);
  await showBaleSearchResults(bot, chatId, userId);
  return true;
}

/** Final review before the photo gate. Notes auto-filled lines (TRF-6). */
async function showDispatchConfirm(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  session.step = 'dispatch_confirm';
  delete session.docKind; delete session.gate;
  sessionStore.set(userId, session);
  if (session.bt) { await showDispatchConfirmBt(bot, chatId, userId, session); return; } // TRF-26
  const picked = session.pl.flatMap((p) => p.sel);
  const perLineAt = (cap) => session.pl.map((p) => (p.sel.length < p.qty
    ? ` • ${p.design}/${shadeWord(p.shade)}: ${p.sel.length}/${p.qty} ⚠️ short`
    : ` • ${p.design}/${shadeWord(p.shade)}: ${balesWithin(p.sel, cap)}`)).join('\n');
  // TRF-14 — the order named its bales: any deviation between requested and
  // selected is spelled out here, loudly, before the Dispatch button.
  const warns = [];
  for (const p of session.pl) {
    if (!p.wanted) continue;
    const selSet = new Set(p.sel.map(String));
    const notPicked = p.wanted.filter((w) => !selSet.has(w));
    if (!notPicked.length) continue;
    const standIns = p.sel.map(String).filter((s) => !p.wanted.includes(s));
    warns.push(`⚠️ ${p.design}/${shadeWord(p.shade)}: order asked for *${notPicked.join(', ')}*`
      + (standIns.length ? ` — you are dispatching *${standIns.join(', ')}* instead` : ' — not selected'));
  }
  const warnBlock = warns.length
    ? `\n\n${warns.join('\n')}\n_Only dispatch a different bale if it is what is PHYSICALLY loaded._`
    : '';
  // TRF-15 — nothing ticked means nothing to dispatch: the bot never fills
  // in bales on its own, so the button only appears once a human has ticked.
  if (!picked.length) {
    await render(bot, chatId, userId,
      `🚚 *${session.requestId}* — no bales ticked yet\n${perLineAt(Infinity)}\n\n`
      + '_Tick the bales that are physically loaded, line by line — the bot never picks for you._',
      [[{ text: '◀ Back to bales', callback_data: 'trf:bl:bk' }],
        [{ text: '❌ Decline', callback_data: `trf:dec:${session.requestId}` }]]);
    return;
  }
  const leftOn = session.leftOn || dateCalendar.lagosISO(0);
  const isToday = leftOn === dateCalendar.lagosISO(0);
  // The card must be delivered for the load to be dispatched at all: every
  // ticked number is printed while it fits one message, else the most that fit.
  const cutNote = (cap) => (session.pl.some((p) => p.sel.length >= p.qty && p.sel.length > cap)
    ? '\n_Not every bale number is printed here: ◀ Back shows what is ticked on each line._' : '');
  await render(bot, chatId, userId,
    fitBales((o) => `🚚 *${session.requestId}* — dispatch ${picked.length} bale(s)?\n${perLineAt(o.cap)}${cutNote(o.cap)}${warnBlock}\n\n`
    + `*${session.from}* → *${session.to}*\n`
    + `📅 Left the store: *${fmtDate(leftOn)}*${isToday ? ' (today)' : ''}\n`
    + '📸 _A load photo/PDF is required next._'),
    [[{ text: '🚚 Dispatch', callback_data: 'trf:bl:go' }],
      [{ text: '📅 Change date', callback_data: 'trf:dq' }],
      [{ text: '◀ Back', callback_data: 'trf:bl:bk' }, { text: '❌ Decline', callback_data: `trf:dec:${session.requestId}` }]]);
}

/**
 * TRF-26 (final check) — rule 4 on the new review: a typed order named its
 * bales, and any difference between those numbers and what is loaded is said
 * in words before the Dispatch button, as the old review does (TRF-14). A
 * complete pin is compared with the complete bales ticked; an opened bale's
 * pin with the opened bales whose thans are loaded. Numbers are compared
 * without leading zeros, as the picker finds them.
 * @param {object} session the picker's session (`pl` per line)
 * @returns {string[]} one line per order line that differs
 */
function pinWarnings(session) {
  const numKey = require('../services/stockImportService').baleKey;
  const out = [];
  for (const p of session.pl || []) {
    const head = `⚠️ ${transferPurpose.md(p.design)} / ${transferPurpose.md(transferUnits.shadeText(p))}:`;
    const list = (ns) => transferPurpose.md(ns.join(', '));
    const pins = p.pins || [];
    if (pins.length) {
      const keys = new Set(p.selB);
      const loaded = p.cb.filter((c) => keys.has(c.key)).map((c) => String(c.n));
      const has = (ns, n) => ns.some((x) => numKey(x) === numKey(n));
      const notPicked = pins.filter((w) => !has(loaded, w));
      if (notPicked.length) {
        const standIns = loaded.filter((n) => !has(pins, n));
        out.push(`${head} order asked for ${list(notPicked)}`
          + (standIns.length ? ` — you are dispatching ${list(standIns)} instead` : ' — not selected'));
      }
    }
    const loosePins = (p.loosePins || []).map((x) => String(x.n));
    if (loosePins.length) {
      const from = p.ob.filter((o) => openedLoaded(p, o) > 0).map((o) => String(o.n));
      const has = (ns, n) => ns.some((x) => numKey(x) === numKey(n));
      const notPicked = loosePins.filter((w) => !has(from, w));
      if (notPicked.length) {
        const standIns = from.filter((n) => !has(loosePins, n));
        out.push(`${head} order asked for loose thans of ${list(notPicked)}`
          + (standIns.length ? ` — you are loading from ${list(standIns)} instead` : ' — not selected'));
      }
    }
  }
  return out;
}

/**
 * TRF-26 — spec 3.3: the review before dispatch, in complete bales and loose
 * thans. Every difference from the order is said in words on its line; the
 * total of thans is the check figure (D7). Fitted as one message.
 */
async function showDispatchConfirmBt(bot, chatId, userId, session) {
  const load = pickedLoad(session);
  const ref = transferPurpose.bold(shortTransferRef(session.requestId));
  const total = { bales: load.reduce((s, d) => s + d.sent, 0), thans: load.reduce((s, d) => s + d.thans, 0) };
  if (!total.bales && !total.thans) {
    // Nothing loaded: nothing to dispatch (the bot never loads for him).
    await render(bot, chatId, userId,
      `🚚 ${ref} — nothing loaded yet\n${load.map((d) => btLoadLine(d).text).join('\n')}\n\n`
      + transferPurpose.italic('Tick what is physically loaded, line by line — the bot never picks for you.'),
      [[{ text: '◀ Back to bales', callback_data: 'trf:bl:bk' }],
        [{ text: '❌ Decline', callback_data: `trf:dec:${session.requestId}` }]]);
    return;
  }
  const leftOn = session.leftOn || dateCalendar.lagosISO(0);
  const totalLine = transferUnits.totalLine({ dispatched: load });
  const warns = pinWarnings(session);
  const warnBlock = warns.length
    ? `${warns.join('\n')}\n${transferPurpose.italic('Only dispatch a different bale if it is what is PHYSICALLY loaded.')}\n` : '';
  const build = ({ cap }) => {
    const lines = load.map((d) => btLoadLine(d, cap));
    const cut = lines.some((l) => l.cut)
      ? `\n${transferPurpose.italic('Not every bale number is printed here: ◀ Back shows what is ticked on each line.')}` : '';
    return `🚚 ${ref} — dispatch ${transferUnits.qtyText(total)}?\n${lines.map((l) => l.text).join('\n')}${cut}\n`
      + warnBlock
      + `${totalLine ? `${totalLine}\n` : ''}`
      + `${transferPurpose.md(session.from)} → ${transferPurpose.md(session.to)} · ${fmtDate(leftOn)}\n\n`
      + `📸 ${transferPurpose.italic('A load photo/PDF is required next.')}`;
  };
  await render(bot, chatId, userId, fitBales(build),
    [[{ text: '🚚 Dispatch', callback_data: 'trf:bl:go' }],
      [{ text: '📅 Change date', callback_data: 'trf:dq' }],
      [{ text: '◀ Back', callback_data: 'trf:bl:bk' }, { text: '❌ Decline', callback_data: `trf:dec:${session.requestId}` }]]);
}

/* ── TRF-16: departure date (owner, 03-Aug) ─────────────────────────── */

const DATE_MAX_DAYS_BACK = 90;

/** Quick chips + a door to the month grid. */
async function showDepartureDates(bot, chatId, userId, note) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'dispatch_date';
  sessionStore.set(userId, session);
  const rows = dateCalendar.quickChipRows('trf');
  rows.push([{ text: '◀ Back to review', callback_data: 'trf:bl:bk' }]);
  await render(bot, chatId, userId,
    `🚚 *${session.requestId}*\n\n📅 *When did the goods leave ${session.from}?*\n`
    + `${note ? `\n${note}\n` : ''}\n_Tap a chip, open the calendar, or type it (e.g. ${fmtDate(dateCalendar.lagosISO(1))})._`,
    rows);
}

/** Month grid for `ym`. */
async function showDepartureCalendar(bot, chatId, userId, ym, opts = {}) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = 'dispatch_date';
  sessionStore.set(userId, session);
  const rows = dateCalendar.calendarRows('trf', ym, { maxDaysBack: DATE_MAX_DAYS_BACK, highlight: opts.highlight });
  rows.push([{ text: '◀ Back to review', callback_data: 'trf:bl:bk' }]);
  await render(bot, chatId, userId,
    `🚚 *${session.requestId}*\n\n${opts.note ? `${opts.note}\n\n` : ''}`
    + `📆 *Tap the day the goods left ${session.from}* (up to ${DATE_MAX_DAYS_BACK} days back). Dots are out of range.`,
    rows);
}

/** Every date entry point lands here: range-gate, store, back to review. */
async function applyDepartureDate(bot, chatId, userId, iso) {
  const session = sessionStore.get(userId);
  if (!session) return;
  const check = dateCalendar.checkRange(iso, DATE_MAX_DAYS_BACK);
  if (!check.ok) {
    await showDepartureCalendar(bot, chatId, userId, dateCalendar.lagosISO(0).slice(0, 7), {
      note: check.reason === 'future'
        ? `⚠️ ${fmtDate(iso)} is in the FUTURE — goods cannot have left yet.`
        : `⚠️ ${fmtDate(iso)} is more than ${DATE_MAX_DAYS_BACK} days back — ask an admin if that is genuine.`,
    });
    return;
  }
  session.leftOn = iso;
  sessionStore.set(userId, session);
  await showDispatchConfirm(bot, chatId, userId);
}

/**
 * TRF-6 — arm the mandatory-photo gate: seal the tapped/anchored card (no
 * buttons left behind), then send the photo prompt as a FRESH message at the
 * bottom of the chat and anchor the flow on it. The actual state change
 * happens in handleFile when the photo/PDF arrives.
 *
 * @param {object} bot @param {number|string} chatId @param {string} userId
 * @param {string} requestId
 * @param {'dispatch'|'receive'} docKind
 * @param {{sealMessageId?:number, sealText?:string, promptText:string, kb:Array, keep?:object}} p
 *   `keep` = extra session fields to retain (e.g. the dispatcher's picks).
 */
async function armDocGate(bot, chatId, userId, requestId, docKind, p) {
  if (p.sealMessageId && p.sealText) {
    await bot.editMessageText(p.sealText, {
      chat_id: chatId, message_id: p.sealMessageId, parse_mode: 'Markdown',
    }).catch(() => { /* deleted / identical — the fresh prompt still lands */ });
  }
  const sent = await bot.sendMessage(chatId, p.promptText, {
    parse_mode: 'Markdown', reply_markup: { inline_keyboard: p.kb || [] },
  });
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: 'await_doc', gate: true, requestId, docKind,
    flowMessageId: (sent && sent.message_id) || null,
    ttlMs: 30 * 60 * 1000, // taking the dispatch/receive photo — outlasts the default TTL
    ...(p.keep || {}),
  });
}

/**
 * TRF-6 — bale review confirmed: DON'T dispatch yet. Require the load
 * photo/PDF first; handleFile applies the dispatch when it arrives.
 */
async function askDispatchDoc(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  const requestId = session.requestId;
  // TRF-26 — the B + t picker says what was loaded (`2B + 6t picked ✔`).
  const pickedWords = session.bt
    ? transferUnits.qtyText(pickedLoad(session).reduce((c, d) => ({ bales: c.bales + d.sent, thans: c.thans + d.thans }), { bales: 0, thans: 0 }), { empty: '0B' })
    : `${session.pl.flatMap((p) => p.sel).length} bale(s)`;
  await armDocGate(bot, chatId, userId, requestId, 'dispatch', {
    sealMessageId: session.flowMessageId,
    sealText: `🚚 *${shortTransferRef(requestId)}* — ${pickedWords} picked ✔`,
    promptText: `📸 *Photo required — ${shortTransferRef(requestId)}*\n`
      + `Send a photo or PDF of the load now to complete the dispatch.\n`
      + `_Nothing moves until it arrives._`,
    // Label matches where trf:bl:bk actually goes at the gate: the review.
    kb: [[{ text: '◀ Back to review', callback_data: 'trf:bl:bk' },
      { text: '❌ Decline', callback_data: `trf:dec:${requestId}` }]],
    // TRF-16 — leftOn must survive the gate: the dispatch applies when the
    // photo lands, long after the date was picked.
    keep: {
      pl: session.pl, from: session.from, to: session.to,
      idx: session.idx || 0, leftOn: session.leftOn || null,
      ...(session.bt ? { bt: true, held: session.held } : {}), // TRF-26
    },
  });
}

/** Apply the dispatch once the gate photo has landed (TRF-6). */
async function completeDispatch(bot, session, userId) {
  const requestId = session.requestId;
  // TRF-26 — the B + t picker hands over v2 picks (complete bales by number
  // and container, loose thans by row); every rule is checked again on a
  // fresh read by the service.
  const manualPicks = session.bt ? picksOfBt(session) : (session.pl || []).map((p) => p.sel);
  const row = await transferService.findTransfer(requestId);
  // TRF-18 (owner, 05-Aug-2026) — a NON-ADMIN's dispatch does not move
  // stock: the package parks for admin approval. An admin in the dispatcher
  // seat flips immediately — the admin's own action IS the approval.
  if (!auth.isAdmin(userId)) {
    const sub = await transferService.submitForAdminReview(requestId, userId, manualPicks,
      { leftOn: session.leftOn || null });
    if (!sub.ok) return { ok: false, message: btRefusal(sub) };
    // TRF-26 — a package of loose thans (or one the service trimmed) says
    // what was logged in B + t and what was left out and why. A package of
    // complete bales that went as picked keeps today's words (section 6).
    // Review A6 — a load MORE than its order is said too (section 6: only a
    // load not more than its order keeps today's words), as on the admin's seal.
    // Review B1 — the one rule (transferUnits.loadInBt), or a trimmed load.
    if (session.bt && (transferUnits.loadInBt(sub.aj) || (sub.dropped || []).length)) {
      const aj = sub.aj;
      return {
        ok: true,
        adminReview: true,
        sealWith: (tail = '') => fitBales((o) => {
          // Review A2 — nothing has moved yet: the difference is "logged".
          const notes = [transferUnits.totalLine(aj), loadDiff(aj, { verb: 'logged' }), ...dropNotes(sub.dropped, o.cap)].filter(Boolean);
          return `🛂 *${shortTransferRef(requestId)} — sent for admin approval*\n${headOf(aj)}\n`
            + `${transferUnits.qtyText(transferUnits.loadCounts(aj), { empty: '0B' })} logged · nothing moves until an admin approves.`
            + `${notes.length ? `\n${notes.join('\n')}` : ''}${tail}`;
        }),
      };
    }
    const n = (sub.aj.pendingDispatch.bales || []).length;
    return {
      ok: true,
      adminReview: true,
      sealText: `🛂 *${shortTransferRef(requestId)} — sent for admin approval*\n`
        + `${headOf(sub.aj)}\n${n} bale(s) logged · nothing moves until an admin approves.`,
    };
  }
  const res = await transferService.dispatch(requestId, userId, manualPicks,
    { leftOn: session.leftOn || null });
  // WH-R1 — the removed-destination refusal names a store: escaped for this Markdown card.
  if (!res.ok) return { ok: false, message: session.bt || res.destinationRemoved ? btRefusal(res) : res.message };
  const aj = res.aj;
  try {
    const card = receiverCard(requestId, aj, await pushStatus(requestId, aj));
    await bot.sendMessage(aj.receiver, card.text, { parse_mode: 'Markdown', reply_markup: card.kb });
  } catch (e) { logger.warn(`transferFlow: receiver DM failed: ${e.message}`); }
  await notifyAdmins(bot, requestId, aj, 'dispatched 🚚', userId);
  if (row) await notifyRequester(bot, row, requestId, aj, 'dispatched 🚚', userId);
  const shortNote = res.short ? '\n⚠️ _Partially dispatched — some lines were short of stock._' : '';
  // TRF-INT1 — bales lost to a concurrent transaction between pick and flip
  // are dropped from the claim; the dispatcher must know they did NOT go.
  const conflictNote = res.conflicts && res.conflicts.length
    ? `\n🚫 _NOT dispatched (taken by another transaction just now): ${res.conflicts.join(', ')} — re-pick if they must still go._`
    : '';
  // TRF-26 — a load of loose thans, one the service trimmed, or one that is
  // more than the order: B + t per line, the total of thans, what was left
  // out and why. A load of complete bales as picked keeps today's seal.
  // Review B1 — the one rule (transferUnits.loadInBt), or a trimmed load.
  if (session.bt && (transferUnits.loadInBt(aj) || (res.dropped || []).length)) {
    return {
      ok: true,
      sealWith: (tail = '') => fitBales((o) => {
        const lines = (aj.dispatched || []).map((d) => btLoadLine(d, o.cap));
        const notes = [transferUnits.totalLine(aj), transferUnits.loadDiffLine(aj), ...dropNotes(res.dropped, o.cap, 'done')].filter(Boolean);
        return `🚚 *${shortTransferRef(requestId)} dispatched* — ${transferUnits.qtyText(transferUnits.loadCounts(aj), { empty: '0B' })} logged\n${headOf(aj)}\n`
          + `${lines.map((l) => l.text).join('\n')}${notes.length ? `\n${notes.join('\n')}` : ''}${tail}`;
      }),
    };
  }
  // TRF-12 — bale numbers ride each row now; no flat list on the seal.
  return {
    ok: true,
    sealWith: (tail = '') => fitBales((o) => `🚚 *${shortTransferRef(requestId)} dispatched* — bales logged\n${headOf(aj)}\n${dispatchedBlock(aj, { ...o, chip: false })}${shortNote}${conflictNote}` + tail),
  };
}

/**
 * TRF-26 — a refused B + t dispatch: the service's reason, and what it left
 * out and why when it says (every pick was gone, say). Plain words: the
 * caller prints it after `⚠️ <id> —` in a Markdown message.
 */
function btRefusal(res) {
  const notes = dropNotes(res && res.dropped, Infinity, 'refused');
  return `${transferPurpose.md((res && res.message) || 'Nothing was moved.')}${notes.length ? `\n${notes.join('\n')}` : ''}`;
}

/**
 * The label of a receipt's notices: `received ✅`, `received ✅ (all 10, in 2
 * deliveries)`, `partly received 📦 (6 of 10)`. TRF-26 — a loose load counts
 * in B + t: `(all 4B + 19t, in 2 deliveries)`, `(2/4B + 6/19t)`.
 */
function receivedLabel(aj, st, closed) {
  const deliveries = st.receipts.length;
  const bt = unitsBt(aj);
  if (closed) {
    return deliveries > 1 ? `received ✅ (all ${bt ? unitQty(aj, st.bales) : st.bales.length}, in ${deliveries} deliveries)` : 'received ✅';
  }
  return `partly received 📦 (${bt ? transferUnits.fractionText(aj, st.received) : `${st.received.length} of ${st.bales.length}`})`;
}

/** Apply the receipt once the gate photo has landed (TRF-6). */
async function completeReceipt(bot, session, userId) {
  const requestId = session.requestId;
  const row = await transferService.findTransfer(requestId);
  // TRF-21 — the gate may carry the bales ticked on the arrival picker; no
  // picks = everything still on the road (the pre-TRF-21 path).
  const picks = Array.isArray(session.rcvBales) && session.rcvBales.length ? { bales: session.rcvBales } : {};
  // TRF-22 (owner, 07-Oct-2026) — with the review on, the receiver only
  // REPORTS: nothing flips until one admin confirms on the transfer card.
  if (await receiptReviewOn()) {
    const rep = await transferService.reportReceipt(requestId, userId, picks);
    if (!rep.ok) return { ok: false, message: rep.message };
    const st = transferService.receiptState(await ensureLineBales(rep.aj));
    if (unitsBt(rep.aj)) {
      // TRF-26 — the report of a loose load names its units: complete
      // numbers and each line's loose thans by colour and count (D6).
      const raj = rep.aj;
      return {
        ok: true, reported: true, report: rep.n, delivery: 0,
        captionNote: captionBales(captionLead('receive', requestId), (cap) => ` — receipt ${rep.n}: ${transferUnits.unitList(raj, rep.bales, cap)} (awaiting an admin)`),
        sealText: `📦 *${shortTransferRef(requestId)} — receipt ${rep.n} reported*\n`
          + `${unitQty(raj, rep.bales)}: ${unitWords(raj, rep.bales, BALE_PREVIEW_MAX)}${st.received.length ? ` · ${unitQty(raj, st.received)} received earlier` : ''}\n`
          + '🛂 _With the admins to confirm — nothing moves until one of them taps ✅. You will be told._',
      };
    }
    return {
      ok: true, reported: true, report: rep.n, delivery: 0,
      captionNote: captionBales(captionLead('receive', requestId), (cap) => ` — receipt ${rep.n}: ${balesWithin(rep.bales, cap)} (awaiting an admin)`),
      sealText: `📦 *${shortTransferRef(requestId)} — receipt ${rep.n} reported*\n`
        + `${rep.bales.length} bale(s): ${baleListPreview(rep.bales)}${st.received.length ? ` · ${st.received.length} received earlier` : ''}\n`
        + '🛂 _With the admins to confirm — nothing moves until one of them taps ✅. You will be told._',
    };
  }
  const res = await transferService.confirmReceipt(requestId, userId, picks);
  if (!res.ok) return { ok: false, message: res.message };
  const aj = await ensureLineBales(res.aj); // TRF-12 — pre-storage transfers
  const st = transferService.receiptState(aj);
  const deliveries = st.receipts.length;
  const label = receivedLabel(aj, st, res.closed);
  // TRF-26 — what one delivery carried: units by name, never a token (D6).
  const bt = unitsBt(aj);
  const listOf = (units, cap) => (bt ? unitWords(aj, units, cap) : balesWithin(units, cap));
  const captionOf = (units, cap) => (bt ? transferUnits.unitList(aj, units, cap) : balesWithin(units, cap));
  await notifyAdmins(bot, requestId, aj, label, userId);
  if (row) await notifyRequester(bot, row, requestId, aj, label, userId);
  // TRF-21 — the dispatcher hears about every delivery too: what landed and
  // what is still on the road is their load as much as the receiver's. (An
  // admin dispatcher already got the admin card above; the actor never
  // needs telling.)
  const dispatcher = String(aj.dispatcher || '');
  if ((!res.closed || deliveries > 1) && dispatcher && dispatcher !== String(userId)
      && !config.access.adminIds.includes(dispatcher)
      && !(row && String(row.user) === dispatcher)) {
    try {
      const ctx = await pushContext(requestId, aj);
      await bot.sendMessage(aj.dispatcher,
        fitBales((o) => `${shortCard(requestId, aj, label)}${noticeLines(aj, ctx.row)}${ctx.status ? `\n${ctx.status}` : ''}\n📦 This delivery: ${listOf(res.received, o.cap)}${heldTail(aj, ctx.row)}`),
        { parse_mode: 'Markdown', reply_markup: await noticeKb(requestId, aj, ctx.row, aj.dispatcher) });
    } catch (_) { /* best-effort */ }
  }
  // TRF-INT1 — the receive flipped fewer rows than dispatch logged: the
  // sheet was touched outside the pipeline. Close, but tell the admins.
  let mismatchNote = '';
  if (res.mismatch) {
    mismatchNote = '\n⚠️ _Stock records did not fully match this transfer — admins notified._';
    for (const adminId of config.access.adminIds) {
      try {
        await bot.sendMessage(adminId,
          `⚠️ *${shortTransferRef(requestId)} receive mismatch* — ${mismatchWords(res.mismatch, res.aj)}. The Inventory sheet was changed outside the transfer pipeline; check the AuditLog (transfer.receive\\_mismatch).`,
          { parse_mode: 'Markdown' });
      } catch (_) { /* best-effort */ }
    }
  }
  if (!res.closed) {
    return {
      ok: true,
      partial: true,
      delivery: res.delivery,
      captionNote: captionBales(captionLead('receive', requestId), (cap) => ` — delivery ${deliveries}: ${captionOf(res.received, cap)}`),
      sealWith: (tail = '') => fitBales((o) => `📦 *${shortTransferRef(requestId)} — ${bt ? transferUnits.fractionText(aj, st.received) : `${st.received.length} of ${st.bales.length}`} received* — `
        + `${listOf(res.received, o.cap)} now live at *${aj.to}*; ${bt ? unitQty(aj, res.remaining) : res.remaining.length} still on the road.`
        + `${mismatchNote}\n_Your transfer card is updated — use it for the next delivery._` + tail),
    };
  }
  if (res.recovered) {
    return {
      ok: true,
      delivery: res.delivery,
      captionNote: '',
      sealWith: (tail = '') => fitBales((o) => `✅ *${shortTransferRef(requestId)} received* — ${bt ? 'everything' : 'every bale'} was already live at *${aj.to}*; the transfer is now closed.\n${headOf(aj)}\n${dispatchedBlock(aj, { ...o, chip: false })}` + tail),
    };
  }
  const seriesNote = deliveries > 1 ? ` (in ${deliveries} deliveries)` : '';
  return {
    ok: true,
    delivery: res.delivery,
    captionNote: deliveries > 1 ? captionBales(captionLead('receive', requestId), (cap) => ` — delivery ${deliveries}: ${captionOf(res.received, cap)}`) : '',
    sealWith: (tail = '') => fitBales((o) => `✅ *${shortTransferRef(requestId)} received* — ${bt ? 'the goods are' : 'bales are'} now live at *${aj.to}*${seriesNote}.\n${headOf(aj)}\n${dispatchedBlock(aj, { ...o, chip: false })}${mismatchNote}` + tail),
  };
}

/* ── TRF-21: arrival picker (which of the dispatched bales are here now) ── */

const RCV_CHIPS_PER_PAGE = 24;

/**
 * TRF-21 (owner, 30-Sep-2026) — open the arrival tick list anchored on the
 * tapped receiver card. Every outstanding bale starts UNTICKED
 * (BUSINESS_RULES §2 — the bot never pre-ticks physical stock); the
 * receiver ticks the numbers physically in front of them, then the photo
 * gate applies the receipt for exactly those. Bales confirmed by an earlier
 * delivery are not offered again.
 */
async function startReceivePicker(bot, chatId, userId, row, messageId, backCb = null) {
  const aj = await ensureLineBales(row.actionJSON); // TRF-12 — per-line numbers
  const st = transferService.receiptState(aj);
  const remaining = new Set(st.remaining);
  const items = [];
  const seen = new Set();
  for (const d of (Array.isArray(aj.dispatched) ? aj.dispatched : [])) {
    for (const b of (Array.isArray(d.bales) ? d.bales : []).map(String)) {
      if (remaining.has(b) && !seen.has(b)) { seen.add(b); items.push({ pkg: b, design: String(d.design || ''), shade: String(d.shade || '') }); }
    }
  }
  for (const b of st.remaining) if (!seen.has(b)) { seen.add(b); items.push({ pkg: b, design: '', shade: '' }); }
  if (unitsBt(aj)) {
    // TRF-26 (D8) — one chip per complete bale (`8801`) and ONE per line's
    // loose thans (`🧵 Gray · 6 loose`, the design added when two would read
    // the same): a line whose count is short is left unticked and stays on
    // the road. Each item carries what it counts, for the B + t figures.
    items.length = 0;
    for (const it of transferUnits.receiptItems(aj, st.remaining)) {
      const c = transferUnits.unitCounts(aj, [it.unit]);
      items.push({ pkg: it.unit, label: it.label, group: it.group, b: c.bales, t: c.thans });
    }
    // Review B5 — in the order of the card above: by design as the card groups
    // them, then line by line, a line's complete bales before its loose thans.
    const ds = Array.isArray(aj.dispatched) ? aj.dispatched : [];
    const designAt = new Map();
    ds.forEach((d, i) => { const k = String(d.design || ''); if (!designAt.has(k)) designAt.set(k, i); });
    const lineOfUnit = (u) => {
      const t = transferUnits.tokenIndex(u);
      if (t >= 0) return t;
      const i = ds.findIndex((d) => Array.isArray(d.bales) && d.bales.map(String).includes(String(u)));
      return i < 0 ? ds.length : i;
    };
    const rank = (it) => {
      const i = lineOfUnit(it.pkg);
      const d = ds[i];
      return [d ? designAt.get(String(d.design || '')) : ds.length, i, transferUnits.isLooseToken(it.pkg) ? 1 : 0];
    };
    const ranked = items.map((it, k) => ({ it, k, r: rank(it) }));
    ranked.sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1] || a.r[2] - b.r[2] || a.k - b.k);
    items.splice(0, items.length, ...ranked.map((x) => x.it));
  }
  // Review (30-Sep) — the picker is its OWN message: the receiver's card
  // keeps its buttons, and a picker that times out is tombstoned by the
  // janitor without taking the card with it.
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: 'receive_pick', requestId: row.requestId,
    from: aj.from, to: aj.to, _rcv: items, _rcvSel: [], _rcvPage: 0, _backCb: backCb || null,
    _rcvBt: unitsBt(aj), // TRF-26
    _cardMessageId: messageId || null,
    flowMessageId: null,
    ttlMs: 30 * 60 * 1000, // counting bales off a truck — outlasts the default TTL
  });
  await showReceivePicker(bot, chatId, userId);
}

/**
 * TRF-21 — redraw the receiver's card in place from the live row (after a
 * delivery, or when the picker is dropped). Goes through showActionCard so
 * there is one card builder; the synthetic query carries no callback id.
 */
async function refreshCard(bot, chatId, messageId, userId, requestId, backCb) {
  if (!messageId) return;
  const query = { id: null, from: { id: userId }, message: { chat: { id: chatId }, message_id: messageId } };
  try { await showActionCard(bot, query, requestId, backCb ? { backCb } : {}); } catch (_) { /* best-effort */ }
}

/** Render the arrival tick list (paged; chips are session-relative indexes). */
async function showReceivePicker(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.step !== 'receive_pick') return;
  if (session._rcvBt) return showReceivePickerBt(bot, chatId, userId, session);
  const items = session._rcv || [];
  const sel = new Set(session._rcvSel || []);
  const pages = Math.max(1, Math.ceil(items.length / RCV_CHIPS_PER_PAGE));
  const page = Math.min(Math.max(Number(session._rcvPage) || 0, 0), pages - 1);
  session._rcvPage = page;
  sessionStore.set(userId, session);
  const start = page * RCV_CHIPS_PER_PAGE;
  const visible = items.slice(start, start + RCV_CHIPS_PER_PAGE);
  const rows = chunk(visible.map((it, j) => ({
    text: `${sel.has(it.pkg) ? '✅' : '⬜'} ${it.pkg}`, callback_data: `trf:rp:t:${start + j}`,
  })), 3);
  if (pages > 1) {
    rows.push([
      ...(page > 0 ? [{ text: '◀ Previous', callback_data: `trf:rp:pg:${page - 1}` }] : []),
      { text: `${page + 1} / ${pages}`, callback_data: 'trf:noop' },
      ...(page < pages - 1 ? [{ text: 'Next ▶', callback_data: `trf:rp:pg:${page + 1}` }] : []),
    ]);
  }
  if (sel.size) {
    rows.push([{ text: `✅ Confirm ${sel.size} of ${items.length} arrived`, callback_data: 'trf:rp:go' }]);
  }
  rows.push([{ text: '↩ Not now', callback_data: `trf:rp:nn:${session.requestId}` }]);
  // The chips carry numbers only; the text says which design and shade each
  // outstanding number belongs to, so the receiver can check the labels.
  const byLine = new Map();
  for (const it of items) {
    const k = it.design ? `${it.design} · ${shadeLabel(it.shade)}` : 'Other';
    if (!byLine.has(k)) byLine.set(k, []);
    byLine.get(k).push(it.pkg);
  }
  // The list is printed in full while the screen fits one message; the
  // buttons below carry every number either way, page by page.
  const linesAt = (cap) => [...byLine].map(([k, list]) => ` • ${k}: ${balesWithin(list, cap)}`).join('\n');
  const cutNote = (cap) => ([...byLine.values()].some((list) => list.length > cap)
    ? '\n_Not every number is listed above: the buttons carry them all, page by page._' : '');
  const pageNote = pages > 1 ? `\n_Showing ${start + 1}–${start + visible.length} of ${items.length}._` : '';
  await render(bot, chatId, userId,
    fitBales((o) => `📦 *${shortTransferRef(session.requestId)} — which bales are here now?*\n`
    + `*${session.from}* → *${session.to}* · ${items.length} still on the road\n${linesAt(o.cap)}${cutNote(o.cap)}\n\n`
    + `Tick only the bales physically in front of you — the rest stay in transit for the next delivery.\n`
    + `Ticked: *${sel.size}/${items.length}*${pageNote}`),
    rows);
}

/**
 * TRF-26 — what some items of the arrival picker count, in B + t: a complete
 * bale is 1B, a line's loose thans its count of t.
 */
function rcvQty(items, units, empty = '0B') {
  const want = new Set((units || []).map(String));
  const c = { bales: 0, thans: 0 };
  for (const it of items || []) {
    if (!want.has(String(it.pkg))) continue;
    c.bales += intOf(it.b);
    c.thans += intOf(it.t);
  }
  return transferUnits.qtyText(c, { empty });
}

/** TRF-26 — the items' words: `8801, 8802 + 🧵 Gray · 6 loose`, at most `cap` numbers; never a token. */
function rcvWords(items, units, cap = Infinity) {
  const want = new Set((units || []).map(String));
  const picked = (items || []).filter((it) => want.has(String(it.pkg)));
  const nums = picked.filter((it) => !transferUnits.isLooseToken(it.pkg)).map((it) => it.pkg);
  const labels = picked.filter((it) => transferUnits.isLooseToken(it.pkg)).map((it) => it.label);
  return transferPurpose.md([nums.length ? balesWithin(nums, cap) : '', ...labels].filter(Boolean).join(' + ')) || '—';
}

/**
 * TRF-26 (spec 3.5, D8) — the arrival tick list of a load in complete bales
 * and loose thans: one chip per complete bale (`⬜ 8801`) and one per line's
 * loose thans (`⬜ 🧵 Gray · 6 loose`); nothing ticked before the receiver
 * taps, every tick undone by a second tap (rule 2). The text lists what is
 * still on the road line by line, and the counts are in B + t.
 */
async function showReceivePickerBt(bot, chatId, userId, session) {
  const items = session._rcv || [];
  const sel = new Set(session._rcvSel || []);
  const pages = Math.max(1, Math.ceil(items.length / RCV_CHIPS_PER_PAGE));
  const page = Math.min(Math.max(Number(session._rcvPage) || 0, 0), pages - 1);
  session._rcvPage = page;
  sessionStore.set(userId, session);
  const start = page * RCV_CHIPS_PER_PAGE;
  const visible = items.slice(start, start + RCV_CHIPS_PER_PAGE);
  const rows = chunk(visible.map((it, j) => ({
    text: `${sel.has(it.pkg) ? '✅' : '⬜'} ${it.label || it.pkg}`, callback_data: `trf:rp:t:${start + j}`,
  })), 3);
  if (pages > 1) {
    rows.push([
      ...(page > 0 ? [{ text: '◀ Previous', callback_data: `trf:rp:pg:${page - 1}` }] : []),
      { text: `${page + 1} / ${pages}`, callback_data: 'trf:noop' },
      ...(page < pages - 1 ? [{ text: 'Next ▶', callback_data: `trf:rp:pg:${page + 1}` }] : []),
    ]);
  }
  const all = items.map((it) => it.pkg);
  if (sel.size) {
    rows.push([{ text: `✅ Confirm ${rcvQty(items, [...sel])} of ${rcvQty(items, all)} arrived`, callback_data: 'trf:rp:go' }]);
  }
  rows.push([{ text: '↩ Not now', callback_data: `trf:rp:nn:${session.requestId}` }]);
  const byLine = new Map();
  for (const it of items) {
    const k = it.group || 'Other';
    if (!byLine.has(k)) byLine.set(k, []);
    byLine.get(k).push(it.pkg);
  }
  const numsOf = (list) => list.filter((u) => !transferUnits.isLooseToken(u)).length;
  const linesAt = (cap) => [...byLine].map(([k, list]) => ` • ${transferPurpose.md(k)}: ${rcvWords(items, list, cap)}`).join('\n');
  const cutNote = (cap) => ([...byLine.values()].some((list) => numsOf(list) > cap)
    ? '\n_Not every number is listed above: the buttons carry them all, page by page._' : '');
  const pageNote = pages > 1 ? `\n_Showing ${start + 1}–${start + visible.length} of ${items.length}._` : '';
  await render(bot, chatId, userId,
    fitBales((o) => `📦 *${shortTransferRef(session.requestId)} — what is here now?*\n`
    + `${transferPurpose.bold(session.from)} → ${transferPurpose.bold(session.to)} · ${rcvQty(items, all)} still on the road\n${linesAt(o.cap)}${cutNote(o.cap)}\n\n`
    + 'Tick only what is physically in front of you. A line\'s loose thans are one tick: tick it only when every one of them is here. '
    + 'The rest stay in transit for the next delivery.\n'
    + `Ticked: *${rcvQty(items, [...sel], '0')}* of ${rcvQty(items, all)}${pageNote}`),
    rows);
}

/** TRF-21 — ticks confirmed: arm the photo gate for exactly those bales. */
async function askReceiptDoc(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.step !== 'receive_pick') return;
  const picked = (session._rcvSel || []).slice();
  if (!picked.length) { await showReceivePicker(bot, chatId, userId); return; }
  const requestId = session.requestId;
  const rest = (session._rcv || []).length - picked.length;
  // TRF-26 — a loose load counts what was ticked, and what stays, in B + t.
  const items = session._rcv || [];
  const bt = !!session._rcvBt;
  const others = items.map((it) => it.pkg).filter((u) => !picked.includes(u));
  const tickedQty = bt ? rcvQty(items, picked) : `${picked.length} bale(s)`;
  await armDocGate(bot, chatId, userId, requestId, 'receive', {
    sealMessageId: session.flowMessageId,
    sealText: `📦 *${shortTransferRef(requestId)}* — ${tickedQty} ticked ✔ · receipt pending 📸`,
    promptText: `📸 *Photo required — ${shortTransferRef(requestId)}*\n`
      + (bt
        ? `Send a photo or PDF of the ${tickedQty} received now (${rcvWords(items, picked, BALE_PREVIEW_MAX)}).\n`
          + `They go live at ${transferPurpose.bold(session.to)} when it arrives; the other ${rcvQty(items, others)} stay on the road.`
        : `Send a photo or PDF of the ${picked.length} bale(s) received now (${baleListPreview(picked)}).\n`
          + `_They go live at *${session.to}* when it arrives; the other ${rest} stay on the road._`),
    kb: [[{ text: '↩ Not now', callback_data: `trf:nn:${requestId}` }]],
    keep: {
      rcvBales: picked, cardMessageId: session._cardMessageId || null,
      pickerMessageId: session.flowMessageId || null, backCb: session._backCb || null,
    },
  });
}

/* ── load photo / PDF (dispatch + receive), reusing driveBackup ────────── */

/**
 * Post-hoc attach prompt (non-gate) — used only by rearmDoc for transfers
 * whose stage already applied (e.g. legacy cards from before TRF-6). Arms an
 * await_doc session WITHOUT the gate flag: handleFile just attaches the file,
 * it does not move stock.
 */
async function promptForDoc(bot, chatId, userId, requestId, docKind, base, messageId) {
  // SJ-4 — a fresh await_doc session would drop any warnings tracked on the
  // one it replaces; sweep them first.
  await disposeAux(bot, chatId, userId);
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: 'await_doc', requestId, docKind, flowMessageId: messageId || null,
    ttlMs: 30 * 60 * 1000, // taking the attachment photo — outlasts the default TTL
  });
  const verb = docKind === 'receive' ? 'received goods' : 'load';
  // Give the same escape the gate prompts have — an empty keyboard left the
  // user stuck on this card until the 30-min TTL expired.
  await render(bot, chatId, userId,
    `${base}\n\n📸 Send a photo or PDF of the ${verb} now to attach it.`,
    [[{ text: '↩ Not now', callback_data: `trf:nn:${requestId}` }]]);
}

/**
 * TRF-6 — Skip is retired: photos are mandatory. Old messages may still
 * carry the button; answer with the new rule and re-arm the attach prompt.
 */
async function skipDoc(bot, query, code, requestId) {
  await bot.answerCallbackQuery(query.id, {
    text: '📸 Photos are now required for transfers — please send the photo/PDF.',
    show_alert: true,
  }).catch(() => {});
  return rearmDoc(bot, query, code, requestId, { answered: true });
}

/** Re-arm the attach prompt (legacy Attach buttons / after session expiry). */
async function rearmDoc(bot, query, code, requestId, opts = {}) {
  const userId = String(query.from.id);
  const row = await transferService.findTransfer(requestId);
  if (!row) {
    // APX-5 — dead end = toast, not another message in the chat.
    if (!opts.answered) await bot.answerCallbackQuery(query.id, { text: '🚚 Transfer not found or already closed.', show_alert: true }).catch(() => {});
    return true;
  }
  if (!opts.answered) await bot.answerCallbackQuery(query.id).catch(() => {});
  const aj = row.actionJSON;
  const kind = code === 'r' ? 'receive' : 'dispatch';
  const allowed = kind === 'receive' ? aj.receiver : aj.dispatcher;
  if (userId !== String(allowed) && !auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Only the assigned person can attach this.', show_alert: true }).catch(() => {});
    return true;
  }
  // APC-1 Phase C — re-arming a gate replaces the per-user session too:
  // never clobber another transfer's live picks/gate without the choice.
  const busy = busyWithAnotherTransfer(userId, requestId);
  if (busy) {
    await bot.sendMessage(query.message.chat.id,
      `✋ Finish ${shortTransferRef(busy.requestId)} first (or ↩ Not now it), then tap Attach again.`);
    return true;
  }
  const base = `🚚 *${shortTransferRef(requestId)}* — ${stateLabel(row)}`;
  await promptForDoc(bot, query.message.chat.id, userId, requestId, kind, base, query.message.message_id);
  return true;
}

/**
 * TRF-6 — receiver's "Not now" on the photo gate: stand down without
 * confirming. The prompt message turns back into the actionable receiver
 * card, and the transfer stays in_transit (still in My Tasks).
 */
async function gateNotNow(bot, query, requestId) {
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const userId = String(query.from.id);
  const chatId = query.message.chat.id;
  const session = sessionStore.get(userId);
  let viaPicker = null;
  // APC-1 Phase C — only stand down THIS transfer's gate: a stale "Not now"
  // must never kill the gate another transfer is currently waiting on.
  if (session && session.type === SESSION_TYPE && session.step === 'await_doc' && session.gate
      && String(session.requestId) === String(requestId)) {
    await disposeAux(bot, chatId, userId); // SJ-4 — sweep file-type warnings
    // TRF-21 — a gate armed from the arrival picker left the receiver's own
    // card standing (with its buttons) and a sealed picker above the prompt.
    if (session.cardMessageId) {
      viaPicker = { cardMessageId: session.cardMessageId, pickerMessageId: session.pickerMessageId || null, backCb: session.backCb || null };
    }
    sessionStore.clear(userId);
  }
  const row = await transferService.findTransfer(requestId);
  if (!row || row.status !== 'pending') return true;
  if (viaPicker) {
    // The card is the live surface: the prompt and the "receipt pending"
    // picker seal go (a seal that outlives the gate would read as a receipt
    // in progress), and the card is redrawn from the row where it stands.
    for (const mid of [query.message.message_id, viaPicker.pickerMessageId]) {
      if (!mid) continue;
      try { await bot.deleteMessage(chatId, mid); } catch (_) {
        await bot.editMessageText(`📦 *${shortTransferRef(requestId)}* — nothing received, nothing changed.`, {
          chat_id: chatId, message_id: mid, parse_mode: 'Markdown',
        }).catch(() => {});
      }
    }
    await refreshCard(bot, chatId, viaPicker.cardMessageId, userId, requestId, viaPicker.backCb);
    return true;
  }
  const card = receiverCard(requestId, await ensureLineBales(row.actionJSON),
    waitingLine(row, await nameMap([
      (row.actionJSON || {}).dispatcher, (row.actionJSON || {}).receiver, row.user])));
  await bot.editMessageText(card.text, {
    chat_id: query.message.chat.id, message_id: query.message.message_id,
    parse_mode: 'Markdown', reply_markup: card.kb,
  }).catch(() => {});
  return true;
}

/**
 * Capture a dispatch/receive photo or PDF while an await_doc session is live.
 *
 * TRF-6 gate sessions (armed by askDispatchDoc / the Received tap): the file
 * IS the trigger — the dispatch/receipt is applied first, and only then are
 * the counterparty + admins notified, so nobody hears about a move that
 * didn't happen. Non-gate sessions (legacy post-hoc attach) just store the
 * file. Archiving to Drive stays best-effort — the Telegram file itself is
 * always forwarded, so a Drive outage never blocks the transfer.
 * Returns true when consumed.
 */
async function handleFile(bot, msg) {
  const userId = String(msg.from.id);
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE || session.step !== 'await_doc') return false;
  const chatId = msg.chat.id;
  const { requestId } = session;
  const kind = session.docKind || 'dispatch';

  let fileId = null; let mimeType = ''; let fileName = '';
  if (msg.photo && msg.photo.length) {
    fileId = msg.photo[msg.photo.length - 1].file_id;
    mimeType = 'image/jpeg';
    fileName = `transfer-${requestId}.jpg`;
  } else if (msg.document) {
    fileId = msg.document.file_id;
    mimeType = (msg.document.mime_type || '').toLowerCase();
    fileName = msg.document.file_name || `transfer-${requestId}`;
    if (!DOC_MIMES.includes(mimeType)) {
      const ext = (fileName.split('.').pop() || '').toLowerCase();
      mimeType = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' }[ext] || mimeType;
    }
  } else {
    return false;
  }
  if (!DOC_MIMES.includes(mimeType)) {
    const warn = await bot.sendMessage(chatId, '⚠️ Send a photo (JPG/PNG) or a PDF to continue.');
    if (warn && warn.message_id) trackAux(userId, warn.message_id); // SJ-4
    return true;
  }

  // TRF-6: gate sessions apply the state change FIRST. A stale gate (someone
  // else already dispatched/declined) fails cleanly here, before any
  // notification goes out.
  let sealText = null;
  // A seal that lists bale numbers is fitted WITH the line added under it
  // below (the photo line and the file's link), as one message.
  let sealWith = null;
  let captionNote = '';
  let delivery = 0;
  let report = 0; // TRF-22 — the receipt report this document belongs to
  let cardStale = false;
  if (session.gate) {
    const done = kind === 'receive'
      ? await completeReceipt(bot, session, userId)
      : await completeDispatch(bot, session, userId);
    if (!done.ok) {
      const flowMessageId = session.flowMessageId;
      await disposeAux(bot, chatId, userId); // SJ-4 — sweep file-type warnings
      sessionStore.clear(userId);
      await bot.editMessageText(`⚠️ *${requestId}* — ${done.message}`, {
        chat_id: chatId, message_id: flowMessageId, parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] },
      }).catch(() => {});
      return true;
    }
    sealText = done.sealText;
    sealWith = typeof done.sealWith === 'function' ? done.sealWith : null;
    captionNote = done.captionNote || '';
    delivery = done.delivery || 0;
    report = done.report || 0;
    // TRF-21 — a receipt taken through the picker leaves the receiver's own
    // card standing; it is redrawn from the live row once the photo is on.
    cardStale = kind === 'receive' && !!session.cardMessageId;
  }

  let archive = null;
  try {
    const dl = await telegramFiles.downloadTelegramFile(bot, fileId);
    let uploader = msg.from.first_name || `user-${userId}`;
    try { const u = await usersRepository.findByUserId(userId); if (u && u.name) uploader = u.name; } catch (_) { /* fall back */ }
    archive = await driveBackup.archiveFile(dl.buffer, dl.mimeType || mimeType, {
      uploader, originalName: fileName, kind: 'photo',
    });
  } catch (e) {
    logger.warn(`transferFlow: doc archive failed: ${e.message}`);
  }
  const url = (archive && archive.drive && archive.drive.webViewLink) || '';
  await transferService.attachDoc(requestId, kind, {
    url, name: (archive && archive.readableName) || fileName, fileId, mime: mimeType, by: userId,
    ...(delivery ? { delivery } : {}),
    ...(report ? { report } : {}),
  });

  // Forward the file for eyes-on to the counterparty, admins, and requester.
  const row = await transferService.findTransfer(requestId);
  const aj = row && row.actionJSON;
  const caption = `${captionLead(kind, requestId)}${captionNote}`;
  const targets = new Set();
  if (aj) {
    // TRF-18 — while the package awaits admin approval the receiver has no
    // goods coming yet; they hear about it (card + photo) on approve.
    const parked = kind === 'dispatch' && aj.stage === 'admin_review';
    if (!parked) {
      targets.add(String(kind === 'receive' ? aj.dispatcher : aj.receiver));
    }
    for (const a of config.access.adminIds) targets.add(String(a));
    // While parked, the requester forward must not leak to the receiver
    // through the back door of having RAISED the transfer themselves.
    if (row.user && !(parked && String(row.user) === String(aj.receiver))) {
      targets.add(String(row.user));
    }
  }
  targets.delete(userId);
  for (const t of targets) {
    if (!t) continue;
    try {
      if (msg.photo && msg.photo.length) await bot.sendPhoto(t, fileId, { caption });
      else await bot.sendDocument(t, fileId, { caption });
    } catch (_) { /* best-effort */ }
  }

  const flowMessageId = session.flowMessageId;
  await disposeAux(bot, chatId, userId); // SJ-4 — sweep file-type warnings
  sessionStore.clear(userId, 'completed');
  const linkNote = url ? `\n🔗 ${url}` : '';
  const head = sealText || `🚚 *${requestId}*`;
  const photoLine = `\n📸 *${kind === 'receive' ? 'Receipt' : 'Dispatch'} photo attached*${linkNote}`;
  await bot.editMessageText(
    sealWith ? sealWith(photoLine) : `${head}${photoLine}`,
    { chat_id: chatId, message_id: flowMessageId, parse_mode: 'Markdown', disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] } },
  ).catch(() => {});
  if (cardStale) {
    // The sealed picker is done with; the card carries the live state.
    if (session.pickerMessageId) {
      try { await bot.deleteMessage(chatId, session.pickerMessageId); } catch (_) {
        await bot.editMessageText(`📦 *${shortTransferRef(requestId)}* — delivery ${delivery || ''} logged ✔`, {
          chat_id: chatId, message_id: session.pickerMessageId, parse_mode: 'Markdown',
        }).catch(() => {});
      }
    }
    await refreshCard(bot, chatId, session.cardMessageId, userId, requestId, session.backCb || null);
  }
  // TRF-18 — the doc is on the row now; the admin review cards can go out.
  // Sent AFTER attachDoc so the 📄/🧮 chips on the card have a doc to open.
  if (kind === 'dispatch' && aj && aj.stage === 'admin_review') {
    await sendAdminReviewCards(bot, requestId).catch((e) =>
      logger.warn(`transferFlow: admin review cards failed: ${e.message}`));
  }
  // TRF-22 — the receipt document is on the report; the admins get the
  // transfer card with 🛂 Confirm Receipt n (never the reporter).
  if (kind === 'receive' && report) {
    await sendReceiptReviewCards(bot, requestId, userId).catch((e) =>
      logger.warn(`transferFlow: receipt review cards failed: ${e.message}`));
  }
  return true;
}

/* ── TRF-22: the receipt gate — the admin's side ───────────────────────── */

/**
 * The transfer card as the ADMIN sees it while a receipt waits: per-bale
 * ✅ / 🛂 marks, every report with its verdict, one button for the report
 * to confirm. The reporter never gets the button (two people per receipt).
 */
async function receiptReviewCard(requestId, row, names, viewerId, opts = {}) {
  const aj = await ensureLineBales(row.actionJSON);
  const pend = transferService.pendingReport(aj);
  const st = transferService.receiptState(aj);
  // Words in front of the card (the heading of the message it is sent in) are fitted with it.
  const front = typeof opts.prefix === 'string' ? opts.prefix : '';
  // TRF-26 (spec 3.4, 3.5) — a loose load: the head and the progress in
  // B + t, the total of thans, and (a load logged the new way) the view
  // switch; in another view the lines are drawn in it.
  const bt = unitsBt(aj);
  const viewing = loggedBt(aj);
  const view = viewing ? viewOf(opts.view) : 'b';
  const block = (o) => {
    if (view === 'b') return dispatchedBlock(aj, o);
    const body = btViewBody(aj, view, { cap: o.cap });
    return `${body.text}${body.cut ? `\n${transferPurpose.italic(BALES_NOTE_HERE)}` : ''}`;
  };
  const qty = bt ? unitQty(aj, st.bales) : `${st.bales.length} bale(s)`;
  const total = bt ? transferUnits.totalLine(aj) : '';
  const progress = bt
    ? `🟡 ${transferUnits.fractionText(aj, st.received)} received · 🚚 ${unitQty(aj, st.remaining)} still on the road`
    : `🟡 ${st.received.length} of ${st.bales.length} received · 🚚 ${st.remaining.length} still on the road`;
  const text = fitBales((o) => `${front}🚚 *${shortTransferRef(requestId)} · ${mdEscape(aj.from || '?')} → ${mdEscape(aj.to || '?')} · ${qty}*`
    + `${total ? `\n${total}` : ''}${purposeBlock(aj, row)}\n`
    + `${waitingLine(row, names)}\n${departedLine(aj).replace(/^\n/, '')}${aj.dispatcher ? ` · dispatched by ${mdEscape(names[String(aj.dispatcher)] || String(aj.dispatcher))}` : ''}\n`
    + `${progress}\n\n`
    + `${block(o)}${reportsBlock(aj, names)}`);
  const rows = [];
  if (pend) {
    if (String(pend.by) === String(viewerId)) rows.push([{ text: `🔒 Receipt ${pend.n} — you reported it; another admin confirms`, callback_data: 'trf:noop' }]);
    else {
      rows.push([{ text: `🛂 Confirm Receipt ${pend.n}`, callback_data: `trf:rcok:${requestId}:${pend.n}` }]);
      // TRF-24 — the way out sits on the FIRST card, beside the way in.
      rows.push([{ text: `✖ Cancel Receipt ${pend.n}`, callback_data: `trf:rcno:${requestId}:${pend.n}` }]);
    }
  }
  if (viewing) rows.push(...viewRow(requestId, view, transitTok(aj)));
  rows.push(...balesChipRow(requestId, aj), ...docRows(requestId, aj));
  return { text, rows };
}

/** Every name a transfer card may print: the parties and every report's people. */
function cardPeople(row) {
  const aj = (row && row.actionJSON) || {};
  return [row && row.user, aj.dispatcher, aj.receiver,
    ...transferService.receiptReports(aj).flatMap((r) => [r.by, r.confirmedBy, r.sentBackBy])].filter(Boolean);
}

/** DM every admin except the reporter the transfer card with 🛂 Confirm Receipt n. */
async function sendReceiptReviewCards(bot, requestId, reporterId) {
  const row = await transferService.findTransfer(requestId);
  const pend = row && transferService.pendingReport(row.actionJSON);
  if (!row || !pend) return;
  const names = await nameMap(cardPeople(row));
  for (const adminId of config.access.adminIds) {
    if (String(adminId) === String(reporterId || pend.by)) continue;
    try {
      const card = await receiptReviewCard(requestId, row, names, adminId, { prefix: `📥 *Receipt ${pend.n} to confirm*\n` });
      await bot.sendMessage(adminId, card.text,
        { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [...card.rows, [{ text: '🔎 View details', callback_data: `trf:info:${requestId}` }]] } });
    } catch (e) { logger.warn(`transferFlow: receipt review card to ${adminId} failed: ${e.message}`); }
  }
}

/** Design · shade of a bale from the dispatched lines, '' when unknown. */
function lineOfBale(aj, bale) {
  // TRF-26 — a loose load names its colour (D10) and knows its tokens' lines.
  const bt = unitsBt(aj);
  const ds = Array.isArray(aj.dispatched) ? aj.dispatched : [];
  const i = bt ? transferUnits.tokenIndex(bale) : -1;
  if (i >= 0) return ds[i] ? `${ds[i].design} · ${transferUnits.shadeText(ds[i])}` : '';
  for (const d of ds) {
    if ((d.bales || []).map(String).includes(String(bale))) return `${d.design} · ${bt ? transferUnits.shadeText(d) : shadeLabel(d.shade)}`;
  }
  return '';
}

/** trf:rcok — the drill-down: this report alone, its document delivered beneath. */
async function showReceiptReview(bot, query, requestId, n) {
  const userId = String(query.from.id);
  const chatId = query.message.chat.id;
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  const row = await transferService.findTransfer(requestId);
  const aj = row && await ensureLineBales(row.actionJSON);
  const pend = row && transferService.pendingReport(aj);
  if (!pend || Number(pend.n) !== Number(n)) {
    await bot.answerCallbackQuery(query.id, { text: `Receipt ${n} is no longer awaiting confirmation.`, show_alert: true }).catch(() => {});
    return showActionCard(bot, query, requestId);
  }
  if (String(pend.by) === userId) {
    await bot.answerCallbackQuery(query.id, { text: 'You reported this receipt — a different admin must confirm it.', show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const names = await nameMap([pend.by]);
  const st = transferService.receiptState(aj);
  const after = st.received.length + pend.bales.length;
  // One bale a line, as before, while the card fits one message. A receipt
  // too large for that (this is the card with ✅ Confirm receipt on it: it
  // must be delivered for the stock to move at all) lists its bales by
  // design and shade, with the most numbers that fit.
  const lineAt = (b) => (lineOfBale(aj, b) ? mdEscape(lineOfBale(aj, b)) : '');
  const perBale = pend.bales.map((b) => ` • ${b}${lineAt(b) ? ` · ${lineAt(b)}` : ''}`).join('\n');
  const byLine = new Map();
  for (const b of pend.bales) {
    const k = lineAt(b) || 'Other';
    if (!byLine.has(k)) byLine.set(k, []);
    byLine.get(k).push(b);
  }
  const grouped = (cap) => `${[...byLine].map(([k, list]) => ` • ${k} ×${list.length}: ${balesWithin(list, cap)}`).join('\n')}`
    + ([...byLine.values()].some((list) => list.length > cap) ? `\n_${BALES_NOTE_CARD}_` : '');
  const bt = unitsBt(aj);
  // TRF-26 — a loose load: one line per complete bale and one per line's
  // loose thans (`6 loose thans · 9031-C · 3 - Gray`), the counts in B + t.
  const unitLine = (u) => {
    const i = transferUnits.tokenIndex(u);
    if (i < 0) return ` • ${transferPurpose.md(u)}${lineAt(u) ? ` · ${lineAt(u)}` : ''}`;
    const n = intOf(((aj.dispatched || [])[i] || {}).thans);
    return ` • ${n} loose than${n === 1 ? '' : 's'}${lineAt(u) ? ` · ${lineAt(u)}` : ''}`;
  };
  const groupedBt = (cap) => `${[...byLine].map(([k, list]) => ` • ${k} · ${unitQty(aj, list)}: ${unitWords(aj, list, cap)}`).join('\n')}`
    + ([...byLine.values()].some((list) => transferUnits.numbersOnly(list).length > cap) ? `\n${transferPurpose.italic(BALES_NOTE_CARD)}` : '');
  const afterUnits = [...st.received, ...pend.bales.map(String).filter((u) => !st.received.includes(u))];
  const afterLine = () => {
    if (!bt) {
      return after >= st.bales.length
        ? `After this: ${st.bales.length} of ${st.bales.length} received — the transfer closes ✅`
        : `After this: ${after} of ${st.bales.length} received — ${st.bales.length - after} still on the road`;
    }
    const rest = st.bales.filter((u) => !afterUnits.includes(u));
    return rest.length
      ? `After this: ${transferUnits.fractionText(aj, afterUnits)} received — ${unitQty(aj, rest)} still on the road`
      : `After this: ${transferUnits.fractionText(aj, afterUnits)} received — the transfer closes ✅`;
  };
  const text = fitBales((o) => `📥 *Receipt ${pend.n} of ${shortTransferRef(requestId)} — to confirm*\n`
    + `Reported by ${mdEscape(names[String(pend.by)] || String(pend.by))} · ${fmtDate(pend.on || pend.at)}${waitedFor(pend.at)}\n`
    + `${mdEscape(aj.from || '?')} → ${mdEscape(aj.to || '?')}\n\n`
    + (bt
      ? `This delivery (${unitQty(aj, pend.bales)}):\n${o.cap === Infinity ? pend.bales.map(unitLine).join('\n') : groupedBt(o.cap)}\n→ flips to available at *${mdEscape(aj.to || '?')}*\n\n`
        + (st.received.length ? `Already confirmed: ${unitWords(aj, st.received, BALE_PREVIEW_MAX)} (${unitQty(aj, st.received)})\n` : '')
      : `This delivery (${pend.bales.length}):\n${o.cap === Infinity ? perBale : grouped(o.cap)}\n→ flips to available at *${mdEscape(aj.to || '?')}*\n\n`
        + (st.received.length ? `Already confirmed: ${baleListPreview(st.received)} (${st.received.length})\n` : ''))
    + afterLine()
    + (pend.doc && (pend.doc.fileId || pend.doc.url) ? `\n\n📎 Receipt ${pend.n} document — sent below` : '\n\n⚠️ _No document on this report yet._'));
  await bot.editMessageText(text, {
    chat_id: chatId, message_id: query.message.message_id, parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [
      [{ text: '✅ Confirm receipt', callback_data: `trf:rcyes:${requestId}:${pend.n}` }, { text: '✖ Cancel receipt', callback_data: `trf:rcno:${requestId}:${pend.n}` }],
      [{ text: '⬅ Back to the transfer', callback_data: `trf:lcard:${requestId}` }],
    ] },
  }).catch(() => {});
  if (pend.doc && (pend.doc.fileId || pend.doc.url)) {
    await sendTransferDoc(bot, { ...query, id: null }, `${requestId}:${pend.n}`, 'receive').catch(() => {});
  }
  return true;
}

/** Tell the receiver, the dispatcher, the requester and the other admins what a confirmation did. */
async function announceReceipt(bot, requestId, res, adminId) {
  const row = await transferService.findTransfer(requestId);
  const aj = await ensureLineBales(res.aj);
  const st = transferService.receiptState(aj);
  const names = await nameMap([adminId, aj.receiver, aj.dispatcher, row && row.user]);
  const admin = mdEscape(names[String(adminId)] || String(adminId));
  const label = receivedLabel(aj, st, res.closed);
  const bt = unitsBt(aj);
  // TRF-25 (row B7) — the short line under the first line; once the goods
  // are all here, the sentence that nothing is held.
  const shortLine = noticeLines(aj, row ? { ...row, actionJSON: aj } : null);
  // The bales of this receipt are listed in full while the message fits one
  // Telegram message (a receipt of several hundred bales would not).
  const textAt = (cap, short) => {
    // TRF-26 — a loose load names its units (never a token) and counts in B + t.
    const bales = (res.received || []).length ? (bt ? unitWords(aj, res.received, cap) : balesWithin(res.received, cap)) : '';
    const rest = bt ? `${unitQty(aj, st.remaining)} still on the road (${unitWords(aj, st.remaining, BALE_PREVIEW_MAX)})`
      : `${st.remaining.length} still on the road (${baleListPreview(st.remaining)})`;
    return res.closed
      ? `✅ *${shortTransferRef(requestId)} — receipt ${res.report.n} confirmed by ${admin}*${short}\n${bales ? `${bales} now live at *${mdEscape(aj.to)}*. ` : ''}${bt ? 'Everything' : 'Every bale'} is received — the transfer is closed.${heldTail(aj, row)}`
      : `✅ *${shortTransferRef(requestId)} — receipt ${res.report.n} confirmed by ${admin}*${short}\n${bales} now live at *${mdEscape(aj.to)}* · ${rest}.\n_Your card is updated — use it for the next delivery._`;
  };
  const receiverText = fitBales((o) => textAt(o.cap, shortLine));
  const targets = new Set([String(aj.receiver || ''), String(aj.dispatcher || '')]);
  targets.delete(String(adminId)); targets.delete('');
  for (const t of targets) {
    try {
      if (t === String(aj.receiver) && !res.closed) {
        // The receiver's copy carries the card itself, whose two lines say it
        // all; the words in front and the card are fitted as ONE message.
        const card = receiverCard(requestId, aj, await pushStatus(requestId, aj), { prefix: (o) => `${textAt(o.cap, '')}\n\n` });
        await bot.sendMessage(t, card.text, { parse_mode: 'Markdown', reply_markup: card.kb });
      } else {
        await bot.sendMessage(t, receiverText, { parse_mode: 'Markdown', reply_markup: await noticeKb(requestId, aj, row, t) });
      }
    } catch (_) { /* best-effort */ }
  }
  await notifyAdmins(bot, requestId, aj, `${label} · receipt ${res.report.n} confirmed by ${admin}`, adminId);
  if (row) await notifyRequester(bot, row, requestId, aj, label, adminId);
}

/** trf:rcyes — one admin confirms: the real receipt runs now. */
async function handleReceiptConfirm(bot, query, requestId, n) {
  const userId = String(query.from.id);
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  const row0 = await transferService.findTransfer(requestId);
  const pend0 = row0 && transferService.pendingReport(row0.actionJSON);
  if (!pend0 || Number(pend0.n) !== Number(n)) {
    await bot.answerCallbackQuery(query.id, { text: `Receipt ${n} is no longer awaiting confirmation.`, show_alert: true }).catch(() => {});
    return showActionCard(bot, query, requestId);
  }
  const res = await transferService.confirmReportedReceipt(requestId, userId);
  if (!res.ok) {
    await bot.answerCallbackQuery(query.id, { text: res.message, show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id, { text: res.closed ? '✅ Received — transfer closed' : `✅ Receipt ${n} confirmed` }).catch(() => {});
  await announceReceipt(bot, requestId, res, userId);
  if (res.mismatch) {
    for (const adminId of config.access.adminIds) {
      try {
        await bot.sendMessage(adminId,
          `⚠️ *${shortTransferRef(requestId)} receive mismatch* — ${mismatchWords(res.mismatch, res.aj)}. The Inventory sheet was changed outside the transfer pipeline; check the AuditLog (transfer.receive\\_mismatch).`,
          { parse_mode: 'Markdown' });
      } catch (_) { /* best-effort */ }
    }
  }
  // The same card, now the transfer after the confirmation (green or yellow).
  return showActionCard(bot, query, requestId);
}

/**
 * TRF-24 (owner, 22-Nov-2026) — one-tap reasons for cancelling a waiting
 * receipt. The first is the owner's rule itself: bales are reported as each
 * delivery arrives, or all together in ONE receipt at the end of the day.
 * `chip` is the button, `reason` is what the receiver and the record read.
 */
const RECEIPT_CANCEL_REASONS = [
  { chip: '📦 Report all bales in one receipt', reason: 'Report all the bales you have received in one receipt.' },
  { chip: '🔢 The bales do not match', reason: 'The bales reported do not match the goods.' },
  { chip: '📎 Document missing or unclear', reason: 'The receipt document is missing or unclear.' },
];
/**
 * TRF-26 (review, B5) — the same reasons, same order (the chip's index is the
 * callback), for a receipt of a load with loose thans: it is not of bales.
 */
const RECEIPT_CANCEL_REASONS_BT = [
  { chip: '📦 Report everything in one receipt', reason: 'Report everything you have received in one receipt.' },
  { chip: '🔢 The goods do not match', reason: 'What was reported does not match the goods.' },
  RECEIPT_CANCEL_REASONS[2],
];
/** The cancel reasons for this transfer's receipt. */
const cancelReasonsFor = (aj) => (aj && Array.isArray(aj.units) && transferUnits.carriesLoose(aj) ? RECEIPT_CANCEL_REASONS_BT : RECEIPT_CANCEL_REASONS);

/** Is this user's live step the typed "why?" of a receipt being cancelled? */
function cancelStepOf(userId) {
  const s = sessionStore.get(userId);
  return s && s.type === SESSION_TYPE && s.step === 'receipt_sendback' ? s : null;
}

/**
 * trf:rcno — ✖ Cancel Receipt n: ask the admin why. A reason chip
 * (trf:rcnr) answers in one tap; a typed line lands in handleText (step
 * receipt_sendback). Nothing is cancelled until one of the two arrives.
 */
async function askSendBackReason(bot, query, requestId, n) {
  const userId = String(query.from.id);
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  const row = await transferService.findTransfer(requestId);
  const pend = row && transferService.pendingReport(row.actionJSON);
  if (!pend || Number(pend.n) !== Number(n)) {
    await bot.answerCallbackQuery(query.id, { text: `Receipt ${n} is no longer awaiting confirmation.`, show_alert: true }).catch(() => {});
    return showActionCard(bot, query, requestId);
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: 'receipt_sendback', requestId, reportNo: Number(n),
    flowMessageId: query.message.message_id, ttlMs: 30 * 60 * 1000,
  });
  const names = await nameMap([pend.by]);
  const who = mdEscape(names[String(pend.by)] || 'The receiver');
  await bot.editMessageText(
    `✖ *Cancel receipt ${n} of ${shortTransferRef(requestId)}*\nNothing moves. ${who} gets the card back and reports again.\n\nWhy? Tap a reason, or reply with your own in one line (3–120 characters).`,
    { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [
        ...cancelReasonsFor(row.actionJSON).map((r, k) => [{ text: r.chip, callback_data: `trf:rcnr:${requestId}:${n}:${k}` }]),
        [{ text: '⬅ Back to the transfer', callback_data: `trf:lcard:${requestId}` }],
      ] } },
  ).catch(() => {});
  return true;
}

/** trf:rcnr — a reason chip: the receipt is cancelled with that reason, in one tap. Session-free. */
async function handleCancelReason(bot, query, requestId, n, k) {
  const userId = String(query.from.id);
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  const row = await transferService.findTransfer(requestId);
  const picked = cancelReasonsFor(row && row.actionJSON)[Number(k)];
  const pend = row && transferService.pendingReport(row.actionJSON);
  if (!picked || !pend || Number(pend.n) !== Number(n)) {
    await bot.answerCallbackQuery(query.id, { text: `Receipt ${n} is no longer awaiting confirmation.`, show_alert: true }).catch(() => {});
    return showActionCard(bot, query, requestId);
  }
  await bot.answerCallbackQuery(query.id, { text: `Receipt ${n} cancelled` }).catch(() => {});
  await completeSendBack(bot, query.message.chat.id, userId,
    { requestId, reportNo: Number(n), flowMessageId: query.message.message_id }, picked.reason);
  return true;
}

/** The reason arrived (a chip or a typed line): cancel the report, re-arm the receiver, tell the admins. */
async function completeSendBack(bot, chatId, userId, session, reason) {
  const { requestId, reportNo: n, flowMessageId } = session;
  // Only the "why?" step is ended — a chip on an old prompt must not wipe
  // whatever other flow this admin has opened since.
  if (cancelStepOf(userId)) sessionStore.clear(userId, 'completed');
  const res = await transferService.sendBackReceipt(requestId, userId, reason);
  if (!res.ok) {
    await bot.sendMessage(chatId, `⚠️ ${res.message}`).catch(() => {});
    return;
  }
  const aj = await ensureLineBales(res.aj);
  const names = await nameMap([userId, aj.receiver]);
  const admin = mdEscape(names[String(userId)] || userId);
  await bot.editMessageText(
    `📥 *Receipt ${n} of ${shortTransferRef(requestId)} — cancelled by you*\nReason: ${mdEscape(reason)}\n\nNothing changed. ${mdEscape(names[String(aj.receiver)] || 'The receiver')} has the card back to report again.`,
    { chat_id: chatId, message_id: flowMessageId, parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '📋 Transfers', callback_data: 'trf:list' }, { text: '🏠 Menu', callback_data: 'act:__back__' }]] } },
  ).catch(() => {});
  if (aj.receiver) {
    try {
      // The words in front and the card are fitted as ONE message: the
      // receiver must get the card back to be able to report again.
      const card = receiverCard(requestId, aj, await pushStatus(requestId, aj), {
        noCancelNote: true,
        prefix: () => `✖ *Receipt ${n} of ${shortTransferRef(requestId)} cancelled by ${admin}*\nReason: ${mdEscape(reason)}\nNothing moved. Report again from this card.\n\n`,
      });
      await bot.sendMessage(aj.receiver, card.text, { parse_mode: 'Markdown', reply_markup: card.kb });
    } catch (_) { /* best-effort */ }
  }
  await notifyAdmins(bot, requestId, aj, `receipt ${n} cancelled ✖ by ${admin}`, userId);
}

/* ── My Tasks integration: "transfers waiting on you" queue ────────────── */

// My Tasks stays scannable — the queue shows at most this many transfers.
const MY_QUEUE_MAX = 6;

/**
 * Build the "🚚 Transfers waiting on you" section for the My Tasks view.
 * Session-free: reads the live ApprovalQueue, so it survives bot restarts
 * and deleted DMs. Each entry gets one button that re-sends the actionable
 * card (Accept & dispatch / Received) via `trf:card:<requestId>`.
 *
 * @param {string} userId Telegram id of the viewer
 * @returns {Promise<{lines: string[], rows: Array<Array<object>>}>}
 *   Markdown lines + inline-keyboard rows; both empty when nothing pends.
 */
async function myQueueSection(userId) {
  const pend = await transferService.getActionableFor(userId);
  if (!pend.length) return { lines: [], rows: [] };
  const lines = ['🚚 *Transfers waiting on you*'];
  const rows = [];
  for (const t of pend.slice(0, MY_QUEUE_MAX)) {
    const aj = t.actionJSON;
    // TRF-20 (3/8) — the duty comes from the STAGE: a parked (admin_review)
    // transfer used to be listed as "waiting for you to dispatch", which it
    // was not; it waits for the admin's approval.
    const duty = transferRow.duty(t);
    const n = (aj.dispatched || []).reduce((s, d) => s + d.sent, 0) || totalBales(aj);
    // TRF-26 — `4B + 19t` for a transfer that carries loose thans.
    const qty = transferUnits.carriesLoose(aj) ? qtyOf(aj) : `${n} bale(s)`;
    lines.push(`   \`${shortTransferRef(t.requestId)}\` ${qty} · ${aj.from} → ${aj.to}`);
    lines.push(`     ${duty.line}${transferPurpose.tailOf(t)}`);
    rows.push([{
      text: transferRow.dutyLabel(t).slice(0, 60),
      callback_data: `trf:card:${t.requestId}`,
    }]);
  }
  if (pend.length > MY_QUEUE_MAX) lines.push(`   _…and ${pend.length - MY_QUEUE_MAX} more_`);
  return { lines, rows };
}

/**
 * The card of a SETTLED transfer (received, declined, rejected) as a list or
 * a request number opens it. Its rows are the card's own (bale chip, docs);
 * the caller adds the reader's own rows in front and the navigation after.
 * TRF-26 — an admin opening a load logged in B + t gets the view switch and,
 * when the load carries loose thans or another view is chosen, the load's
 * lines in that view. Everyone else, and a legacy row, reads today's card.
 * @returns {Promise<{text:string, rows:Array}>}
 */
async function settledCard(requestId, row, userId, view = 'b') {
  const aj = row.actionJSON || {};
  const settledNames = await nameMap([aj.dispatcher, aj.receiver, row.user]);
  // The waiting line already carries the verdict, the person and the date
  // — repeating stateLabel() in the title would say it twice.
  const base = `🚚 *${shortTransferRef(requestId)}*\n${waitingLine(row, settledNames)}\n${compactOf(aj)}${purposeBlock(aj, row, transferAudience.seesName(row, userId))}`;
  const rows = [...balesChipRow(requestId, aj), ...docRows(requestId, aj)];
  if (!auth.isAdmin(userId) || !loggedBt(aj)) return { text: base, rows };
  const v = viewOf(view);
  if (!transferUnits.carriesLoose(aj) && v === 'b') return { text: base, rows: [...viewRow(requestId, v, '-'), ...rows] };
  const text = fitBales(({ cap }) => {
    const body = btViewBody(aj, v, { cap });
    const total = transferUnits.totalLine(aj);
    return `${base}\n${total ? `${total}\n` : ''}${body.text}${body.cut ? `\n${transferPurpose.italic(BALES_NOTE_HERE)}` : ''}`;
  });
  return { text, rows: [...viewRow(requestId, v, '-'), ...rows] };
}

/**
 * TRF-26 (spec 3.4, 5d) — the card a view tap redraws, for the stage the
 * transfer is at NOW. `tok` is the package token the tapped card was drawn
 * with (`-` for a card with no package): a card that is out of date (the
 * package was approved, sent back or re-logged since) gets null, so a view
 * tap can never bring back a live ✅ Approve on a settled package. The
 * receipt cards (step 4) add their stage here.
 * @returns {Promise<{text:string, rows:Array, ownFirst:boolean}|null>}
 */
async function viewCardFor(requestId, row, view, userId, tok, opts = {}) {
  const aj = row.actionJSON || {};
  if (!loggedBt(aj)) return null;
  if (row.status === 'pending' && aj.stage === 'in_transit') {
    // TRF-26 (step 4) — on the road: the admins' receipt confirmation card
    // while a receipt waits for them, else the receiver's card as an admin
    // opens it. Its token follows the receipt (transitTok): a card drawn
    // before a delivery was confirmed, or a report made or cancelled, is out
    // of date and never brings back a ✅ Confirm of a receipt now settled.
    if (String(tok) !== transitTok(aj)) return null;
    if (transferService.pendingReport(aj)) {
      const rv = await receiptReviewCard(requestId, row, await nameMap(cardPeople(row)), userId, { view, prefix: opts.prefix });
      return { text: rv.text, rows: rv.rows, ownFirst: false };
    }
    const names = await nameMap([aj.dispatcher, aj.receiver, row.user]);
    const standIn = String(aj.receiver) !== String(userId)
      ? `\n👤 _You are acting for ${names[String(aj.receiver)] || 'the assigned person'} — this is their card._`
      : '';
    const card = receiverCard(requestId, await ensureLineBales(aj), `${waitingLine(row, names)}${standIn}`, { row, view, admin: true });
    return { text: card.text, rows: card.kb.inline_keyboard, ownFirst: false };
  }
  const pd = aj.pendingDispatch;
  if (row.status === 'pending' && aj.stage === 'admin_review' && pd && !pd.direct) {
    if (String(tok) !== pkgToken(pd)) return null;
    const card = await buildAdminReviewCard(requestId, row, { view });
    return { text: card.text, rows: card.kb.inline_keyboard, ownFirst: false };
  }
  if (row.status !== 'pending') {
    if (String(tok) !== '-') return null;
    const card = await settledCard(requestId, row, userId, view);
    return { text: card.text, rows: card.rows, ownFirst: true };
  }
  return null;
}

/**
 * TRF-26 — `trf:vw:<id>:<view>:<tok|->`: an admin's view switch. Session-free;
 * admin checked on every tap; changes nothing. The tapped message is edited
 * in place: its navigation row (⬅ Back to wherever it was opened from —
 * 📋 Transfers, 🛂 Approvals, 📨 My Requests) is copied from its own keyboard,
 * the reader's own rows are drawn again, and reconcile marks are cleared (a
 * reading of the document is not part of a view: run it again).
 */
async function handleViewSwitch(bot, query, requestId, view, tok) {
  const userId = String(query.from.id);
  if (!auth.isAdmin(userId)) {
    await bot.answerCallbackQuery(query.id, { text: 'Admin only.', show_alert: true }).catch(() => {});
    return true;
  }
  let row = await transferService.findTransfer(requestId);
  if (!row) {
    await bot.answerCallbackQuery(query.id, { text: '🚚 Transfer not found or already closed.', show_alert: true }).catch(() => {});
    return true;
  }
  // APR-NAME — a closed transfer names who closed it in every view, as the
  // card it was opened on does (showActionCard): a closer stored as a bare
  // number is looked up again before the card is redrawn.
  row = await withCloser(row, bot);
  // TRF-26 — the admins' receipt card is DM'd under a heading of its own
  // (`📥 Receipt 2 to confirm`): a redraw keeps it.
  const shownText = String((query.message && query.message.text) || '');
  const head = shownText.match(/^📥 Receipt (\d+) to confirm\n/);
  const card = await viewCardFor(requestId, row, viewOf(view), userId, tok,
    head ? { prefix: `📥 *Receipt ${head[1]} to confirm*\n` } : {});
  if (!card) {
    await bot.answerCallbackQuery(query.id, {
      text: 'This card is out of date — open the transfer again from 📋 Transfers.', show_alert: true,
    }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const tapped = (query.message && query.message.reply_markup && query.message.reply_markup.inline_keyboard) || [];
  // showActionCard's navigation row always carries 📋 Transfers; a DM copy has none.
  const nav = tapped.find((r) => Array.isArray(r) && r.some((b) => b && b.callback_data === 'trf:list'));
  // TRF-26 — a DM receipt card ends with 🔎 View details: kept too.
  const info = nav ? null : tapped.find((r) => Array.isArray(r) && r.some((b) => b && /^trf:info:/.test(String(b.callback_data || ''))));
  const own = nav ? await purposeRows(requestId, row, userId) : [];
  const rows = card.ownFirst ? [...own, ...card.rows] : [...card.rows, ...own];
  if (nav) rows.push(nav);
  if (info) rows.push(info);
  try {
    await bot.editMessageText(card.text, {
      chat_id: query.message.chat.id, message_id: query.message.message_id,
      parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows },
    });
  } catch (e) {
    if (!isNotModified(e)) logger.warn(`transferFlow: view switch of ${requestId} could not be drawn — ${e.message}`);
  }
  return true;
}

/**
 * Re-send the actionable card for a transfer (tapped from the My Tasks
 * queue). Session-free — rebuilt from the live queue row every time.
 * Only the assigned actor (or an admin) gets the card.
 * @returns {Promise<boolean>} true (callback consumed)
 */
async function showActionCard(bot, query, requestId, opts = {}) {
  // APX-5 (owner 31-Jul) — IN-PLACE by contract: tapping a transfer edits
  // the tapped card instead of replying below it. Every reply-below left
  // bale numbers, designs and routes permanently in the chat window
  // (Telegram bots cannot delete messages older than 48h), and stacked
  // cards buried the live list. Toast for dead ends, edit for content;
  // the TRF-6 photo prompt stays a fresh bottom message (owner-locked).
  const chatId = query.message.chat.id;
  const msgId = query.message.message_id;
  const userId = String(query.from.id);
  // TRF-10 (owner 01-Aug) — when the card replaced a LIST in place, the
  // caller passes the callback that re-renders that list here, so ⬅ Back
  // returns exactly where the user came from.
  const navRow = [
    ...(opts.backCb ? [{ text: '⬅ Back', callback_data: opts.backCb }] : []),
    { text: '📋 Transfers', callback_data: 'trf:list' },
    { text: '🏠 Menu', callback_data: 'act:__back__' },
  ];
  const editInPlace = async (text, kb) => {
    const opts = { parse_mode: 'Markdown', reply_markup: kb };
    try {
      await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...opts });
    } catch (e) {
      if (isNotModified(e)) return;
      // Photo-anchored or deleted message — a fresh send is the fallback,
      // never the default.
      await bot.sendMessage(chatId, text, opts).catch(() => {});
    }
  };
  let row = await transferService.findTransfer(requestId);
  if (!row) {
    await bot.answerCallbackQuery(query.id, { text: '🚚 Transfer not found or already closed.', show_alert: true }).catch(() => {});
    return true;
  }
  // TRF-25 — the card is drawn from the transfer as it stands once the
  // decision on its new customer is settled (as the View details card does).
  row = await settleCustomerNotice(bot, row, userId);
  row = await withCloser(row, bot);
  const aj = row.actionJSON;
  // TRF-25 — whatever card a list or a request number opens, the buttons
  // that are the reader's own are on it: 👤 Name the customer (until one is
  // named, also after the goods have arrived) and 📅 Change needed-by date
  // (while the transfer is open). Empty for a transfer that says nothing.
  const own = await purposeRows(requestId, row, userId);
  if (row.status !== 'pending') {
    await bot.answerCallbackQuery(query.id).catch(() => {});
    // TRF-11 bale chip + TRF-9 docs — a settled transfer keeps its numbers
    // and files one tap away.
    const settled = await settledCard(requestId, row, userId, 'b');
    await editInPlace(settled.text, { inline_keyboard: [...own, ...settled.rows, navRow] });
    return true;
  }
  // TRF-18 — a parked package is the ADMIN's move, nobody else's. The admin
  // gets the review card (approve / send back / reconcile); the dispatcher
  // gets a passive status so their old Accept card cannot mislead them.
  if (aj.stage === 'admin_review') {
    await bot.answerCallbackQuery(query.id).catch(() => {});
    if (auth.isAdmin(userId)) {
      const card = await buildAdminReviewCard(requestId, row);
      await editInPlace(card.text, { inline_keyboard: [...card.kb.inline_keyboard, ...own, navRow] });
    } else {
      const names = await nameMap([aj.dispatcher, aj.receiver, row.user]);
      await editInPlace(
        `🛂 *${shortTransferRef(requestId)} — awaiting admin approval*\n${waitingLine(row, names)}\n${compactOf(aj)}${purposeBlock(aj, row, transferAudience.seesName(row, userId))}\n_Nothing moves until an admin approves. You will be told if it is sent back._`,
        { inline_keyboard: [...own, ...balesChipRow(requestId, aj), navRow] });
    }
    return true;
  }
  const toDispatch = aj.stage !== 'in_transit';
  const allowed = toDispatch ? aj.dispatcher : aj.receiver;
  if (userId !== String(allowed) && !auth.isAdmin(userId)) {
    // TRF-25 — the people ON the transfer (who raised it, who dispatches,
    // who receives) may follow it at every stage: whoever does not hold the
    // move gets the transfer's own view (no button of the holder's, only the
    // name / date buttons that are theirs). So 📋 Open on the card that
    // refuses a second order leads somewhere for each of them.
    if (transferPurpose.isOnTransfer(row, userId)) {
      await bot.answerCallbackQuery(query.id).catch(() => {});
      const kb = [...own, ...balesChipRow(requestId, aj), ...docRows(requestId, aj), navRow];
      await editInPlace(await detailCard(row), { inline_keyboard: kb });
      return true;
    }
    await bot.answerCallbackQuery(query.id, { text: 'This card is for the assigned person only.', show_alert: true }).catch(() => {});
    return true;
  }
  await bot.answerCallbackQuery(query.id).catch(() => {});
  let card;
  // TRF-19 — resolve every party once: the card now names whose move it is,
  // which is the whole point of opening someone else's card as an admin.
  const names = await nameMap([aj.dispatcher, aj.receiver, row.user]);
  // TRF-22 — a receipt is with the admins: an admin gets the review view of
  // the SAME card (marks, reports, 🛂 Confirm Receipt n); the receiver gets
  // their frozen card.
  if (!toDispatch && transferService.pendingReport(aj) && auth.isAdmin(userId)) {
    const rv = await receiptReviewCard(requestId, row, await nameMap(cardPeople(row)), userId);
    await editInPlace(rv.text, { inline_keyboard: [...rv.rows, ...own, navRow] });
    return true;
  }
  // An admin may act in either seat (BUSINESS_RULES §8), so the buttons stay
  // — but the card must not read as the admin's OWN duty. Saying whose seat
  // it is turns "please dispatch" from an order into a stand-in.
  const standIn = String(allowed) !== userId
    ? `\n👤 _You are acting for ${names[String(allowed)] || 'the assigned person'} — this is their card._`
    : '';
  const status = `${waitingLine(row, names)}${standIn}`;
  if (toDispatch) {
    card = dispatcherCard(requestId, aj, names[String(aj.receiver)], status, { row });
  } else {
    // TRF-26 — an admin opening the receiver's card gets the view switch.
    card = receiverCard(requestId, await ensureLineBales(aj), status, { row, admin: auth.isAdmin(userId) }); // TRF-12
  }
  await editInPlace(card.text, { inline_keyboard: [...card.kb.inline_keyboard, ...own, navRow] });
  return true;
}

/* ── open-transfers list (read-only) ───────────────────────────────────── */

async function showList(bot, chatId, userId, messageId) {
  const open = await transferService.getOpenTransfers();
  let text = '🚚 *Open transfers*\n';
  if (!open.length) text += '\n_None — everything is settled._';
  const shown = open.slice(0, LIST_MAX);
  // TRF-19 — one name resolution for the whole page: every row says who the
  // transfer is waiting on, and every row is tappable (the list used to be
  // dead text, so seeing a stuck transfer here led nowhere).
  const names = await nameMap(shown.flatMap((t) => {
    const aj = t.actionJSON || {};
    return [aj.dispatcher, aj.receiver, t.user];
  }));
  const rows = [];
  for (const t of shown) {
    const aj = t.actionJSON || {};
    const rst = aj.stage === 'in_transit' ? transferService.receiptState(aj) : null;
    const pendRep = aj.stage === 'in_transit' ? transferService.pendingReport(aj) : null; // TRF-22
    const badge = pendRep ? `🛂 receipt ${pendRep.n} awaiting admin`
      : aj.stage === 'in_transit'
        // TRF-21; TRF-26 — a load with loose thans counts the part delivery `1/4B + 6/19t`.
        ? (rst && rst.partial ? (unitsBt(aj) ? `📦 ${transferUnits.fractionText(aj, rst.received)} received` : `📦 ${rst.received.length} of ${rst.bales.length} received`) : '🚚 in transit')
        : aj.stage === 'admin_review' ? '🛂 awaiting approval' : '⏳ awaiting dispatch';
    const holder = pendRep ? 'an admin' : aj.stage === 'in_transit' ? names[String(aj.receiver)]
      : aj.stage === 'admin_review' ? 'an admin' : names[String(aj.dispatcher)];
    text += `\n\`${shortTransferRef(t.requestId)}\` ${compactOf(aj)} — ${badge}`
      + `\n   _waiting on ${holder || '—'}${waitedFor(t.createdAt)}${transferPurpose.tailOf(t)}_`;
    // TRF-20 (3/8) — the row is the owner's one shape (services/transferRow);
    // the holder and the wait stay in the text block above the buttons.
    rows.push([{
      text: transferRow.label(t).slice(0, 60),
      callback_data: `trf:lcard:${t.requestId}`,
    }]);
  }
  if (open.length > LIST_MAX) text += `\n\n_…and ${open.length - LIST_MAX} more._`;
  rows.push([{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]);
  const opts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };
  if (messageId) {
    // "message is not modified" = screen already correct — success, don't
    // fall through to a duplicate send.
    await bot.editMessageText(text, { chat_id: chatId, message_id: messageId, ...opts }).catch(async (e) => {
      if (isNotModified(e)) return;
      await bot.sendMessage(chatId, text, opts);
    });
  } else {
    await bot.sendMessage(chatId, text, opts);
  }
}

/* ── entry + dispatcher ────────────────────────────────────────────────── */

/**
 * Start the transfer wizard.
 *
 * TRF-8 (owner request, 23-Jul-2026): creation is open to any ACTIVE user
 * (env allow-list ∪ Users sheet, same eligibility style as warehouse
 * audit / other request flows) — no longer admin-only. Governance is
 * deliberately unchanged: the request still rides an ApprovalQueue row,
 * the assigned dispatcher must Accept (photo-gated) before anything
 * moves, the receiver confirms arrival, and admins are briefed at
 * creation (see submit) — the creator gets no approve/accept buttons of
 * their own.
 *
 * @param {object} bot @param {number|string} chatId
 * @param {string} userId @param {number|null} messageId
 * @param {{from: string, design?: string, shade?: string, qty?: number}} [prefill]
 *   Optional context handoff (e.g. from the supply cart). The wizard resumes
 *   at the furthest step the prefill validates against live stock; invalid
 *   parts degrade gracefully to the nearest earlier step.
 */
async function start(bot, chatId, userId, messageId, prefill) {
  if (!auth.isAllowed(String(userId))) {
    await bot.sendMessage(chatId, '🚚 You are not authorized to create transfers.');
    return;
  }
  // 30-min TTL: bale picking + dispatch photo make transfers physically long.
  // TRF-25 — which wizard this request rides is decided once, here.
  const pSteps = await purposeStepsOn();
  const fresh = { type: SESSION_TYPE, step: 'source', flowMessageId: messageId || null, ttlMs: 30 * 60 * 1000, pSteps };
  // TRF-26 — and whether it orders complete bales + loose thans (spec 5g).
  if (await btFor(pSteps)) fresh.bt = true;
  sessionStore.set(userId, fresh);
  if (prefill && prefill.from) {
    await startPrefilled(bot, chatId, userId, prefill);
    return;
  }
  await showSource(bot, chatId, userId);
}

/**
 * Enter the wizard with prefilled context, validating each part against
 * live available stock. Falls back: bad warehouse → source screen, bad
 * design/shade → design screen, bad qty → qty screen.
 * @param {object} bot @param {number|string} chatId @param {string} userId
 * @param {{from: string, design?: string, shade?: string, qty?: number}} prefill
 */
async function startPrefilled(bot, chatId, userId, prefill) {
  const session = sessionStore.get(userId);
  const inv = await availableInventory();
  if (!inv.some((r) => r.warehouse === prefill.from)) {
    await showSource(bot, chatId, userId);
    return;
  }
  session.from = prefill.from;
  sessionStore.set(userId, session);
  // TRF-26 — the Supply Request cart counts packages (bale numbers, opened
  // bales included): each line is turned into complete bales + loose thans,
  // or asked on the quantity screen. The bot never guesses.
  if (session.bt && prefill.unit === 'package' && Array.isArray(prefill.lines) && prefill.lines.length) {
    await startCartBt(bot, chatId, userId, prefill.lines, { container: prefill.container });
    return;
  }
  // TRF-3 — full cart handoff: the lines ARE the selection; go straight to
  // the destination step. No re-picking of designs/shades/quantities.
  if (Array.isArray(prefill.lines) && prefill.lines.length) {
    session.lines = prefill.lines
      .map((l) => ({ design: l.design, shade: l.shade, qty: Math.max(0, parseInt(l.qty, 10) || 0) }))
      .filter((l) => l.design && l.qty > 0);
    if (session.lines.length) {
      session.cartOrigin = true;
      sessionStore.set(userId, session);
      await showDest(bot, chatId, userId);
      return;
    }
  }
  if (!prefill.design || prefill.shade === undefined || prefill.shade === null) {
    await showDesigns(bot, chatId, userId);
    return;
  }
  const avail = transferService.availableBales(inv, prefill.from, prefill.design, prefill.shade).length;
  if (!avail) {
    await showDesigns(bot, chatId, userId);
    return;
  }
  session.design = prefill.design;
  session.shade = prefill.shade;
  sessionStore.set(userId, session);
  const qty = parseInt(prefill.qty, 10);
  if (!qty || qty < 1 || qty > avail) {
    await showQty(bot, chatId, userId);
    return;
  }
  session.qty = qty;
  session.availBales = avail;
  // TRF-25 — the tile keeps a cart: the prefilled goods are its first line.
  if (session.pSteps) {
    addToCart(session, prefill.design, prefill.shade, qty);
    delete session.shade; delete session.qty;
  }
  sessionStore.set(userId, session);
  await showDest(bot, chatId, userId);
}

/**
 * The rows a Supply Request counts under its container filter (SRF-5) — the
 * controller's own rule (getAdjustedAvailability). No container = null: the
 * cart was counted on every container.
 */
function containerView(all, container) {
  if (!container) return null;
  const ab = String(container).toUpperCase();
  const unlabelled = ab === String(inventoryRepository.UNLABELLED_BATCH).toUpperCase();
  return all.filter((r) => {
    const rab = String((r && r.arrivalBatch) || '').toUpperCase();
    return unlabelled ? rab === '' : rab === ab;
  });
}

/** THE one reading of a supply cart as a transfer: the door and the cart's own preview both call it. */
function readCart(all, from, cart, container) {
  return transferUnits.cartRead(all, from, cart, { roster: transferUnits.rosterOf(all), view: containerView(all, container) });
}

/**
 * TRF-26 (spec 3.1, 5d) — the cart door with B + t on. Per line against the
 * store's holding (P = complete + opened bales): everything the store holds
 * (qty = P) → all its complete bales and all its loose thans; a quantity the
 * complete bales cover → complete bales only; anything else is ASKED on the
 * quantity screen (the choice replaces that line). A line the store holds
 * nothing of is left out and named. Lines of one shade written two ways are
 * one line, and a line the cart counted under a container filter is read only
 * when that container and the whole store read it the same, else asked
 * (transferUnits.cartRead).
 * @param {object} bot @param {number|string} chatId @param {string} userId
 * @param {Array<{design:string, shade:string, qty:number, shadeName?:string}>} cart
 * @param {{container?:string}} [opts] the container the Supply Request was filtered to
 */
async function startCartBt(bot, chatId, userId, cart, opts = {}) {
  const session = sessionStore.get(userId);
  const all = await inventoryRepository.getAll();
  const lines = [];
  const dropped = [];
  const noNumber = [];
  const read = readCart(all, session.from, cart, opts.container);
  for (const c of read.lines) {
    let name = c.shadeName;
    if (!name) name = nameOfShade(await shadeNamesOf(session, c.design), c.shade);
    if (c.kind === 'gone' || c.kind === 'bare') {
      // Review B4 — rows with no bale number are there, just not offered (spec 5j): said so.
      (c.kind === 'bare' ? noNumber : dropped).push(`${c.design} · ${transferUnits.shadeText({ shade: c.shade, shadeName: name })}`);
      continue;
    }
    const line = { design: c.design, shade: c.shade, qty: c.qty };
    if (name) line.shadeName = name;
    if (c.thans > 0) line.thans = c.thans;
    if (c.kind === 'ask') line._ask = true;
    // Asked while the cart was filtered to a container: the question says what that container holds.
    if (c.kind === 'ask' && opts.container) line._inView = String(opts.container);
    lines.push(line);
  }
  session.lines = lines;
  session._cartDropped = dropped;
  session._cartNoNumber = noNumber;
  session.cartOrigin = true;
  sessionStore.set(userId, session);
  if (!lines.length) {
    // Nothing of the cart is in this store any more: pick in the tile, and
    // (review B4) the list says why the cart's lines are not there.
    delete session.cartOrigin;
    sessionStore.set(userId, session);
    await showDesignsBt(bot, chatId, userId, { note: cartLeftOutNote(session) });
    return;
  }
  await nextCartAsk(bot, chatId, userId);
}

/**
 * TRF-26 (the Supply Request cart) — the cart read as the transfer it would
 * become, for the cart's own 🚚 Transfer button and its "Transfer Cart"
 * message. The reading is the door's own (readCart) and is never handed to
 * the door: at the tap the door reads the stock again.
 *
 * null when B + t is off, when the door would not read this cart (no cart, no
 * store, nothing available in the store: startPrefilled's own test), or when
 * the transfer would count exactly what the cart counts (complete bales only,
 * nothing to choose, nothing left out): the cart then draws what it always drew.
 * @param {string} from the cart's store
 * @param {Array<{design:string, shade:string, shadeName?:string, quantity:number}>} cart
 * @param {string} [container] the container the Supply Request is filtered to
 * @param {Array<object>} [rows] a stock snapshot to read instead of the sheet
 * @returns {Promise<null|{read:object, counted:string, choose:string}>}
 */
async function cartAsTransfer(from, cart, container, rows) {
  if (!from || !Array.isArray(cart) || !cart.length) return null;
  if (!(await btFor(await purposeStepsOn()))) return null;
  const all = rows || await inventoryRepository.getAll();
  if (!all.some((r) => r.status === 'available' && r.warehouse === from)) return null;
  const read = readCart(all, from, cart.map((c) => ({
    design: c.design, shade: c.shade, shadeName: c.shadeName, qty: c.quantity,
  })), container);
  if (!read.lines.length || read.plain) return null;
  return {
    read,
    counted: transferUnits.qtyText(read.total), // `4B + 19t`; '' when no line is read
    choose: read.packages ? `${packagesWord(read.packages)} to choose` : '',
    left: read.out ? `${read.out} line${read.out === 1 ? '' : 's'} left out` : '',
  };
}

const packagesWord = (n) => `${n} package${n === 1 ? '' : 's'}`;

// How long the cart card may wait for its preview, and how old a stock
// snapshot the BUTTON may read. The card used to be drawn from the session
// alone: a slow or refused sheet read must not hold it (review C1).
const cartPreview = { waitMs: 2000, snapshotMs: 60000 };

/** `p`, or null once `ms` have passed. A late failure of `p` is swallowed. */
function within(p, ms) {
  let timer;
  p.catch(() => {});
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * The label of the cart's 🚚 Transfer button when the transfer would not
 * count what the cart counts: `🚚 Transfer as 4B + 19t` ("as": the cart's own
 * lines count bale numbers, the transfer counts complete bales and loose
 * thans), `🚚 Transfer as 1B + 4t + 3 packages to choose`, `🚚 Transfer ·
 * 3 packages to choose`; a cart line the store no longer holds is said too
 * (`🚚 Transfer as 2B · 1 line left out`). null = the plain button.
 *
 * A hint: it reads the last stock snapshot when that is under a minute old
 * (no sheet read), else the sheet, and gives up after two seconds. Never
 * throws: a preview must not stop a cart.
 */
async function cartTransferButton(from, cart, container) {
  try {
    const recent = inventoryRepository.recentAll ? inventoryRepository.recentAll(cartPreview.snapshotMs) : null;
    const t = await within(cartAsTransfer(from, cart, container, recent), cartPreview.waitMs);
    if (!t) return null;
    const parts = [];
    if (t.counted) parts.push(`as ${[t.counted, t.choose].filter(Boolean).join(' + ')}`);
    else if (t.choose) parts.push(`· ${t.choose}`);
    if (t.left) parts.push(`· ${t.left}`);
    return parts.length ? `🚚 Transfer ${parts.join(' ')}` : null;
  } catch (e) {
    logger.warn(`transferFlow.cartTransferButton: ${e.message}`);
    return null;
  }
}

/**
 * The cart message as it stays behind once 🚚 Transfer is tapped, in complete
 * bales and loose thans — the transfer's own words (`• 3 - Gray · 2B + 6t`).
 * null = the caller's own text (the count in bale numbers, as before): B + t
 * off, a plain cart, a stock read that takes too long, or a text Telegram
 * would refuse (over 4,096 characters as shown). A colour name the cart did
 * not carry is looked up in what is left of the wait; one that does not come
 * in time is left out (`Shade 3`): the counts are never given up for a name.
 * Legacy Markdown; never throws.
 */
async function cartTransferText(from, cart, container) {
  try {
    const began = Date.now();
    const t = await within(cartAsTransfer(from, cart, container), cartPreview.waitMs);
    if (!t) return null;
    const names = {};
    const need = [...new Set(t.read.lines.filter((l) => !l.shadeName).map((l) => l.design))];
    if (need.length) {
      // One after another: the first lookup fills the catalogue's cache for the rest.
      const lookups = (async () => { for (const d of need) await shadeNamesOf(names, d).catch(() => ({})); })();
      await within(lookups, cartPreview.waitMs - (Date.now() - began));
    }
    return cartTextOf(from, t, names._names || {});
  } catch (e) {
    logger.warn(`transferFlow.cartTransferText: ${e.message}`);
    return null;
  }
}

/**
 * The words of {@link cartTransferText}; no read.
 * @param {string} from @param {{read:object, counted:string, choose:string}} t
 * @param {object} known colour names by design (upper case), as shadeNamesOf keeps them
 * @returns {string|null}
 */
function cartTextOf(from, t, known) {
  const productTypesRepository = require('../repositories/productTypesRepository');
  const store = transferPurpose.md(from);
  const byDesign = new Map();
  for (const l of t.read.lines) {
    if (!byDesign.has(l.design)) byDesign.set(l.design, []);
    byDesign.get(l.design).push(l);
  }
  const blocks = [];
  for (const [design, items] of byDesign) {
    const m = productTypesRepository.getMaterialInfo(design) || {};
    const head = `${m.icon || '🧵'} ${transferPurpose.bold(design)} ${transferPurpose.md(m.name || '')}`.trimEnd();
    const bullets = [];
    for (const l of items) {
      const name = l.shadeName || nameOfShade(known[String(design || '').toUpperCase()] || {}, l.shade);
      const shade = transferPurpose.md(transferUnits.shadeText({ shade: l.shade, shadeName: name }));
      let what;
      if (l.kind === 'read') what = transferUnits.qtyText({ bales: l.qty, thans: l.thans });
      else if (l.kind === 'ask') what = `${packagesWord(l.asked)}, bales and thans chosen next`;
      // The door's own words for what it leaves out (cartLeftOutNote).
      else if (l.kind === 'bare') what = `only thans without a bale number in ${store}, left out`;
      else what = `not in ${store} any more, left out`;
      bullets.push(` • ${shade} · ${what}`);
    }
    blocks.push([head, ...bullets].join('\n'));
  }
  const total = [t.counted, t.choose].filter(Boolean).join(' + ');
  const text = `🚚 *Transfer Cart* · 🏭 ${store}${total ? ` · ${total}` : ''}\n\n${blocks.join('\n\n')}`;
  const seen = transferPurpose.shown(text);
  return seen.ok && seen.text.length <= 4096 ? text : null;
}

/* ── TRF-8b: typed bale-list entry (mirror of SELL-T1) ─────────────────── */
//
// "Transfer package 997, 999, 1000 to kano" typed by any active user
// preloads THIS flow: the numbers are validated against available stock
// (per-number skip reasons, SELL-T1 matching rules), grouped into the
// design/shade order lines the flow expects, and a trailing "to <word>"
// that matches a warehouse pre-selects the destination. Everything after
// the preload card is the normal tap wizard — the dispatcher still logs
// the actual bales at dispatch time (order model unchanged).

// Cap the parse so a pasted spreadsheet column can't build a monster cart.
const TYPED_BALES_MAX = 50;
const SKIP_LIST_MAX = 12;

/**
 * Tolerant parse of a typed transfer command: every comma/space-separated
 * number before a trailing "to <words>" is a bale number; the non-numeric
 * tail after the final "to" is the destination hint.
 * @param {string} text raw message text
 * @returns {{numbers: string[], destHint: string|null, truncated: number, thanSuffixes: number}}
 *   `numbers` deduped in typed order (capped); `truncated` = how many
 *   typed numbers fell over the cap; `thanSuffixes` = how many numbers
 *   carried a than part that was set aside (whole bales move).
 */
function parseTypedTransfer(text) {
  const t = String(text || '');
  let numbersPart = t;
  let destHint = null;
  const m = t.match(/\bto\s+([^\d]+?)\s*$/i);
  if (m) { destHint = m[1].replace(/[.!?,;:]+$/, '').trim(); numbersPart = t.slice(0, m.index); }
  // TRF-23 — transfers move WHOLE bales, and the sell grammar comes out of
  // habit: `6189/5` is bale 6189 (its than part set aside, never read as a
  // second bale), `771 x3` is bale 771, a worded "than 3 from package 5801"
  // is bale 5801. Without this the `5` and the `3` would be looked up as
  // bale numbers and match whatever ends in that digit.
  let thanSuffixes = 0;
  // TRF-26 (review, B3) — which typed numbers carried a than part, so the B + t
  // card can say what happens to each (a complete bale travels whole, an
  // opened bale's thans all go). Read by nothing else.
  const suffixed = new Set();
  const cleaned = numbersPart
    .replace(/(\d+)\s*\/\s*\d+(?:\s*[+-]\s*\d+)*/g, (_, bale) => { thanSuffixes += 1; suffixed.add(bale); return bale; })
    .replace(/\bthans?\s+\d+(?:\s*(?:,|and|\+)\s*\d+)*/gi, () => { thanSuffixes += 1; return ' '; })
    .replace(/(\d+)\s*[xX]\s*\d+/g, '$1');
  const seen = new Set();
  const numbers = [];
  for (const raw of cleaned.match(/\d+/g) || []) {
    if (seen.has(raw)) continue;
    seen.add(raw);
    numbers.push(raw);
  }
  const truncated = Math.max(0, numbers.length - TYPED_BALES_MAX);
  return { numbers: numbers.slice(0, TYPED_BALES_MAX), destHint, truncated, thanSuffixes, suffixed };
}

/**
 * TRF-26 — the typed numbers of one store as order lines in complete bales +
 * loose thans. Read on the bale key (design + number + container): a number
 * that stands for two bales in the store is not loaded (`twice`); a complete
 * bale is pinned as today; an opened bale's available thans join their own
 * shade's line as loose thans, the bale named in `looseFrom`.
 * @param {Array<{packageNo:string}>} loaded the typed hits in the source store
 * @param {string} source
 * @returns {Promise<{lines:Array<object>, kept:Array<object>, twice:string[], notes:string[]}>}
 */
async function typedLinesBt(loaded, source, suffixed = new Set()) {
  const all = await inventoryRepository.getAll();
  const avail = (r) => String(r.status || 'available').trim().toLowerCase() === 'available';
  const lineMap = new Map();
  const lineOf = (design, shade) => {
    const sh = isNoShade(shade) ? '' : String(shade);
    const k = `${String(design).toUpperCase()}|${sh.toLowerCase()}`;
    if (!lineMap.has(k)) lineMap.set(k, { design: String(design), shade: sh, qty: 0 });
    return lineMap.get(k);
  };
  const out = { kept: [], twice: [], notes: [], complete: [] };
  // Review B3 — the bale key (spec 5a): `0746` and `746` are ONE bale, named
  // once by the number first typed; a second spelling is said, never loaded twice.
  const seenKeys = new Map();
  for (const b of loaded) {
    const typed = String(b.typed || b.packageNo);
    const lit = all.filter((r) => avail(r) && r.warehouse === source && String(r.packageNo) === String(b.packageNo));
    const keys = [...new Set(lit.map((r) => transferUnits.bKey(r)))];
    if (keys.length !== 1) { if (keys.length > 1) out.twice.push(String(b.packageNo)); continue; }
    // TRF-26 (last check, R4) — the card names the bale by its OWN number
    // (`2` stands for 8802 by its last digits, as the legacy card prints it).
    const own = String(b.packageNo);
    if (seenKeys.has(keys[0])) {
      const first = seenKeys.get(keys[0]);
      // Two spellings of one number (746, 0746) are the same bale; digits read
      // as the end of a longer number are said so.
      let note = `${transferPurpose.md(typed)} is the same bale as ${transferPurpose.md(first)}`;
      if (transferUnits.numKey(typed) !== transferUnits.numKey(own)) note = `${transferPurpose.md(typed)} was read as bale ${transferPurpose.md(own)}, already in this transfer`;
      else if (String(typed) === String(first)) note = `${transferPurpose.md(typed)} is already in this transfer`;
      out.notes.push(`  ℹ️ ${note}`);
      continue;
    }
    seenKeys.set(keys[0], own);
    const here = all.filter((r) => avail(r) && r.warehouse === source && String(r.packageNo || '').trim() && transferUnits.bKey(r) === keys[0]);
    const whole = all.filter((r) => String(r.packageNo || '').trim() && transferUnits.bKey(r) === keys[0]);
    const complete = whole.every((r) => avail(r) && r.warehouse === source);
    const cut = suffixed.has(String(b.typed || '')) || suffixed.has(String(b.packageNo));
    out.kept.push(b);
    if (complete) {
      const ln = lineOf(here[0].design, here[0].shade);
      ln.qty += 1;
      ln.bales = [...(ln.bales || []), String(b.packageNo)];
      out.complete.push(own);
      // A complete bale is never opened by a transfer (D2).
      if (cut) out.notes.push(`  ℹ️ ${transferPurpose.md(own)} travels whole — the than part was ignored`);
      continue;
    }
    for (const r of here) {
      const ln = lineOf(r.design, r.shade);
      ln.thans = (ln.thans || 0) + 1;
      const from = ln.looseFrom || (ln.looseFrom = []);
      const at = from.find((x) => x.packageNo === String(b.packageNo));
      if (at) at.thans += 1; else from.push({ packageNo: String(b.packageNo), thans: 1 });
    }
    const no = transferPurpose.md(own);
    // Review B3 — every available than of an opened bale goes, whatever than was typed.
    const ignored = cut ? ' (the than part was ignored)' : '';
    out.notes.push(here.length === 1
      ? `  ℹ️ ${no} is open — its 1 than goes as a loose than${ignored}`
      : `  ℹ️ ${no} is open — ${cut ? 'all ' : ''}its ${here.length} thans go as loose thans${ignored}`);
  }
  out.lines = [...lineMap.values()];
  // D10 — the catalogue colour name is stored on the line when it is raised.
  const cache = {};
  for (const ln of out.lines) {
    const name = nameOfShade(await shadeNamesOf(cache, ln.design), ln.shade);
    if (name) ln.shadeName = name;
  }
  return out;
}

/** All bales grouped per (warehouse, packageNo) with availability + buyer. */
async function typedBaleMap() {
  const all = await inventoryRepository.getAll();
  const map = new Map();
  for (const r of all) {
    if (!r.packageNo) continue;
    const k = `${r.warehouse}|${r.packageNo}`;
    if (!map.has(k)) {
      map.set(k, { packageNo: String(r.packageNo), warehouse: r.warehouse, design: String(r.design || ''), shade: r.shade, avail: 0, soldTo: '' });
    }
    const b = map.get(k);
    if (r.status === 'available') b.avail += 1;
    else if (r.soldTo && !b.soldTo) b.soldTo = r.soldTo;
  }
  return [...map.values()];
}

/**
 * The available bales one typed number stands for. A bale whose number IS
 * the typed digits wins outright: when one is on record — any store, any
 * status — a longer number that merely ENDS in those digits is never
 * considered, so typing 832 cannot load 1832 (an exact bale that is sold,
 * on the road or in another store is skipped with its own reason instead).
 * The ending match stays as the fallback for a number no bale carries
 * exactly.
 * @param {Array<{packageNo:string, avail:number}>} bales typedBaleMap() rows
 * @param {string} digits the typed number
 * @returns {Array<object>} the matching bales that hold available stock, in sheet order
 */
function typedHits(bales, digits) {
  // The rule itself is shared with the two sale doors — utils/baleNumberMatch.
  return require('../utils/baleNumberMatch').balesForNumber(bales, digits).filter((b) => b.avail > 0);
}

/**
 * Preload the Transfer Stock wizard from a typed message (TRF-8b).
 * Returns true when a card was shown (preload review or the "nothing
 * matched" fallback); false when the text carries no readable numbers —
 * the caller then falls back to the plain redirect card.
 *
 * @param {object} bot @param {number|string} chatId
 * @param {string} userId @param {string} rawText the typed message
 * @returns {Promise<boolean>}
 */
async function startFromText(bot, chatId, userId, rawText) {
  if (!auth.isAllowed(String(userId))) return false;
  const { numbers, destHint, truncated, thanSuffixes, suffixed } = parseTypedTransfer(rawText);
  if (!numbers.length) return false;

  const bales = await typedBaleMap();
  // First pass — available hits per typed number (exact digits first; a
  // packageNo ending with the typed digits only when no bale is exactly it).
  const hitsByNo = numbers.map((digits) => ({ digits, hits: typedHits(bales, digits) }));
  // Source = the warehouse holding the most of the typed bales (a transfer
  // has ONE source; bales elsewhere are skipped with a pointer).
  const tally = new Map();
  for (const { hits } of hitsByNo) {
    for (const w of new Set(hits.map((h) => h.warehouse))) tally.set(w, (tally.get(w) || 0) + 1);
  }
  const top = [...tally.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0];
  const source = top ? top[0] : null;

  const loaded = [];
  const skipped = [];
  for (const { digits, hits } of hitsByNo) {
    const inSource = hits.find((h) => h.warehouse === source);
    // TRF-26 (review, B3) — the number as typed rides along (the B + t card names a bale by it).
    if (inSource) { loaded.push({ ...inSource, typed: digits }); continue; }
    if (hits.length) { skipped.push({ no: digits, reason: `in ${hits[0].warehouse}, not ${source} — start a separate transfer` }); continue; }
    const anywhere = bales.find((b) => String(b.packageNo).replace(/\D/g, '') === digits);
    skipped.push({
      no: digits,
      reason: anywhere && anywhere.soldTo
        ? `already sold to ${anywhere.soldTo}`
        : (anywhere ? 'not available (in transit or sold out)' : 'not found in the sheet'),
    });
  }
  if (truncated) skipped.push({ no: `+${truncated} more`, reason: `over the ${TYPED_BALES_MAX}-bale cap` });

  // TRF-26 — with B + t on, a typed number that is an opened bale loads its
  // available thans as loose thans; one that is two bales in the store is
  // named and not loaded (spec 3.1). Decided once, as the tile does.
  const pSteps = await purposeStepsOn();
  const bt = await btFor(pSteps);
  let btPlan = null;
  if (bt && loaded.length) {
    btPlan = await typedLinesBt(loaded, source, suffixed);
    loaded.length = 0;
    loaded.push(...btPlan.kept);
    for (const no of btPlan.twice) skipped.push({ no, reason: 'is two bales here — pick it in the tile', two: true });
  }

  if (!loaded.length) {
    await bot.sendMessage(chatId,
      '🚚 *Transfer Stock*\n\n⚠️ None of the typed bale numbers matched available stock:\n'
      + skipped.map((x) => `  • ${x.no} — ${x.reason}`).join('\n')
      + '\n\nPick bales the tappable way instead:',
      { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [
        [{ text: '🚚 Open Transfer Stock', callback_data: 'act:transfer_stock' }],
      ] } });
    return true;
  }

  // Group the matched bales into the order lines the flow expects.
  // TRF-14 — the typed numbers are PINNED to each line (owner, 02-Aug: the
  // dispatcher pre-selection must be the requested bales, never a FIFO
  // neighbour of the same design/shade).
  const lineMap = new Map();
  for (const b of (btPlan ? [] : loaded)) {
    const k = `${b.design}|${b.shade}`;
    if (!lineMap.has(k)) lineMap.set(k, { design: b.design, shade: b.shade, qty: 0, bales: [] });
    const ln = lineMap.get(k);
    ln.qty += 1;
    ln.bales.push(String(b.packageNo));
  }
  const lines = btPlan ? btPlan.lines : [...lineMap.values()];

  // Trailing "to <word>" → pre-selected destination when it matches exactly
  // one warehouse (case-insensitive substring, e.g. "kano" → "Kano office").
  let dest = null;
  let destGone = [];
  if (destHint) {
    const set = new Set(bales.filter((b) => b.avail > 0).map((b) => b.warehouse).filter(Boolean));
    try {
      const users = await usersRepository.getAll();
      for (const u of users) for (const w of (u.warehouses || [])) if (w) set.add(w);
    } catch (_) { /* stock-derived warehouses only */ }
    const q = destHint.toLowerCase();
    const cands = [...set].filter((w) => w !== source && String(w).toLowerCase().includes(q));
    // WH-R1 — removed names are taken out before counting: the one LIVE
    // match is preselected; a hint that matched only removed stores says so,
    // and so does a hint that IS a removed store's name (no other store is
    // then preselected in its place). A removed store holds no goods, so it
    // need not be among the candidates: the hint is held against the removed
    // list itself.
    const gone = await whReg().entries('lenient');
    const goneSet = new Set(gone.map((e) => e.key));
    const live = whReg().pickableIn(goneSet, cands);
    const hintKey = whReg().key(destHint);
    const named = cands.find((w) => whReg().isIn(goneSet, w) && whReg().key(w) === hintKey)
      || (gone.find((e) => e.key === hintKey) || {}).name;
    if (named) destGone = [named];
    else if (live.length === 1) dest = live[0];
    else if (!live.length) destGone = cands;
  }

  const fresh = {
    type: SESSION_TYPE, step: 'preload_review', flowMessageId: null,
    from: source, to: dest || undefined, lines, cartOrigin: true,
    ttlMs: 30 * 60 * 1000, // same physically-long budget as the tap wizard
    pSteps, // TRF-25 — the typed line asks for whom and by when too
  };
  if (bt) fresh.bt = true;
  sessionStore.set(userId, fresh);

  const typedTotal = numbers.length + truncated;
  // TRF-26 — a number that is two bales in the store reads as one plain line.
  const skipLines = skipped.slice(0, SKIP_LIST_MAX).map((x) => (x.two ? `  ⚠️ ${x.no} ${x.reason}` : `  ⚠️ ${x.no} — ${x.reason} (skipped)`));
  if (skipped.length > SKIP_LIST_MAX) skipLines.push(`  ⚠️ …and ${skipped.length - SKIP_LIST_MAX} more skipped`);
  // TRF-23 — say so when a `/than` part was set aside, never silently.
  // Review B3 — with B + t the card says per bale what happens to a than part
  // (btPlan.notes); a worded than part names no bale and is counted alone.
  const wordedCuts = btPlan ? Math.max(0, thanSuffixes - suffixed.size) : thanSuffixes;
  if (wordedCuts) {
    skipLines.push(btPlan
      ? `  ℹ️ The than part of ${wordedCuts} number(s) was ignored`
      : `  ℹ️ Whole bales move — the than part of ${wordedCuts} number(s) was ignored`);
  }
  if (btPlan) skipLines.push(...btPlan.notes);
  const destNote = dest ? `\n📍 Destination: *${dest}* (from your message)`
    : (destGone.length ? `\n🔒 ${destGone.map((w) => whReg().mdName(w)).join(', ')} ${destGone.length > 1 ? 'were' : 'was'} removed. Pick another destination.` : '');
  await render(bot, chatId, userId,
    `🚚 *Transfer Stock — preloaded ${loaded.length} of ${typedTotal} typed bale(s)*\nFrom *${source}*\n\n`
    // Review B3 — with B + t only the COMPLETE bales are bales; an opened one is said in its ℹ️ line.
    + `${linesBlock(lines)}\n${btPlan ? (btPlan.complete.length ? `📦 Bales: ${baleListPreview(btPlan.complete)}\n` : '') : `📦 Bales: ${baleListPreview(loaded.map((b) => b.packageNo))}\n`}`
    + (skipLines.length ? `\n${skipLines.join('\n')}\n` : '')
    + destNote
    + `\n\n_This sends an ORDER — the dispatcher logs the actual ${linesCarryLoose(lines) ? 'goods' : 'bales'} when dispatching._\n\nContinue with taps:`,
    [[{ text: dest ? '➡ Continue' : '➡ Pick destination', callback_data: 'trf:pl:go' }], cancelRow(),
      [{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]]);
  return true;
}

/** Step back one wizard screen. */
async function stepBack(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  // TRF-26 — the cart door's asked line has no step behind it (❌ Cancel only).
  if (session.bt && Number.isInteger(session._askAt)) return;
  if (session.pSteps) {
    // TRF-25 — the new steps go back among themselves: the confirm card to
    // the date (a customer) or to "Who is it for?", the date to the
    // customers, the customers to the goods.
    if (await purposeUi.back(bot, chatId, userId)) return;
    if (session.step === 'confirm') {
      // TRF-20 — leaving the confirm card ends the identity of that send.
      delete session.idemKey;
      sessionStore.set(userId, session);
      if (transferPurpose.isForCustomer(session)) await purposeUi.showDate(bot, chatId, userId);
      else await purposeUi.showWhoFor(bot, chatId, userId);
      return;
    }
    if (session.step === 'remove') { await showDest(bot, chatId, userId); return; }
    if (session.step === 'dest' && !session.cartOrigin) {
      // ⬅ Back on the goods undoes the LAST addition: it is taken out and
      // its quantity is asked again.
      const last = undoLastAdd(session);
      if (last) { session.design = last.design; session.shade = last.shade; }
      sessionStore.set(userId, session);
      if (last) await showQty(bot, chatId, userId); else await showDesigns(bot, chatId, userId);
      return;
    }
    // Adding to a request that holds goods: the pickers return to the goods
    // (the source cannot change once a line exists).
    if (addingMore(session) && (session.step === 'shade' || session.step === 'design')) {
      await showDest(bot, chatId, userId);
      return;
    }
  }
  const order = { design: showSource, shade: showDesigns, qty: showShades, dest: showQty, dispatcher: showDest, receiver: showDest, confirm: showDest };
  // MIX-1 — the shade step was passed for a design with no shade: going back
  // to it would only jump forward again, so the quantity step returns to the designs.
  if (session.step === 'qty' && session._shadeSkipped) order.qty = showDesigns;
  // Re-picking destination re-resolves people; clear them.
  if (['dispatcher', 'receiver', 'confirm'].includes(session.step)) { session.dispatcher = null; session.receiver = null; }
  // TRF-20 — the identity belongs to the card as drawn: leaving the confirm
  // card to EDIT the load ends it, and the next confirm card mints a new one.
  // (⬅ Back on the duplicate card returns to the same confirm card and keeps it.)
  if (session.step === 'confirm') delete session.idemKey;
  const target = order[session.step] || showSource;
  sessionStore.set(userId, session);
  await target(bot, chatId, userId);
}

/**
 * Handle a `trf:*` callback.
 * @returns {Promise<boolean>} true when handled.
 */
async function handleCallback(bot, query) {
  const data = query.data || '';
  if (!data.startsWith('trf:')) return false;
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const userId = String(query.from.id);

  // TRF-9b — any transfer tap sweeps this user's fetched doc views first:
  // a delivered dispatch/receipt file is a peek, not a chat resident. The
  // trf:vd tap itself goes through here too, so re-fetching REPLACES the
  // previous copy instead of stacking another. One view stays: the bale list
  // whose own 🧮 Reconcile button was tapped is redrawn in place, so it must
  // still be there (the sweep used to take it down first, and the tap then
  // showed nothing at all).
  try {
    const keep = /^trf:bnr:/.test(data) && query.message ? { except: query.message.message_id } : {};
    await require('../services/ephemeralDocs').sweep(bot, userId, keep);
  } catch (_) { /* viewer state only */ }

  // Session-free actions first (cards live in counterparties' / admins' DMs).
  // The inert chips (the 🔒 "you reported it" lock, the page counter, the
  // calendar's blank cells) sit on cards that outlive any session: a quiet
  // acknowledgement, never the "session has expired" notice below.
  if (data === 'trf:noop' || data === 'trf:u:noop') {
    await bot.answerCallbackQuery(query.id).catch(() => {});
    return true;
  }
  // TRF-24 — the typed "why?" belongs to the prompt on screen. A tap that
  // redraws THAT message (⬅ Back, any card button) ends the step, so a line
  // typed later is never taken as the reason for a prompt that is gone.
  const whyStep = cancelStepOf(userId);
  if (whyStep && query.message && whyStep.flowMessageId === query.message.message_id
    && !/^trf:rcn[or]:/.test(data)) sessionStore.clear(userId);
  const m = data.match(/^trf:(acc|dec|rcv|rcvp|rej|rejc):(.+)$/);
  if (m) return handleAction(bot, query, m[2], m[1]);
  // TRF-21 — arrival picker "Not now": drop the ticks, restore the card.
  const mRpNn = data.match(/^trf:rp:nn:(.+)$/);
  if (mRpNn) {
    const s0 = sessionStore.get(userId);
    const live = s0 && s0.type === SESSION_TYPE && s0.step === 'receive_pick'
      && String(s0.requestId) === mRpNn[1] && s0.flowMessageId === query.message.message_id;
    // Only the LIVE picker may drop the session (a stale copy from an earlier
    // open must not wipe the ticks on the current one); the picker message
    // goes and the receiver's card is redrawn where it stands.
    if (live) {
      await bot.answerCallbackQuery(query.id).catch(() => {});
      sessionStore.clear(userId);
      try { await bot.deleteMessage(chatId, query.message.message_id); } catch (_) {
        await bot.editMessageText(`📦 *${shortTransferRef(mRpNn[1])}* — nothing ticked, nothing changed.`, {
          chat_id: chatId, message_id: query.message.message_id, parse_mode: 'Markdown',
        }).catch(() => {});
      }
      await refreshCard(bot, chatId, s0._cardMessageId, userId, mRpNn[1], s0._backCb || null);
      return true;
    }
    return showActionCard(bot, query, mRpNn[1]);
  }
  // TRF-25 — name the customer / move the needed-by date of a transfer that
  // is already sent. Session-free; the service checks every tap again.
  if (/^trf:(nc|ncl|ncc|ncy|cd|cx):/.test(data)) return factsUi.handle(bot, query, data);
  const mInfo = data.match(/^trf:info:(.+)$/);
  if (mInfo) return showInfo(bot, query, mInfo[1], true);
  // TRF-22 — the receipt gate: drill-down · confirm · cancel (session-free).
  // TRF-24 — trf:rcnr is a one-tap cancel reason.
  const mRcok = data.match(/^trf:rcok:(.+):(\d+)$/);
  if (mRcok) return showReceiptReview(bot, query, mRcok[1], mRcok[2]);
  const mRcyes = data.match(/^trf:rcyes:(.+):(\d+)$/);
  if (mRcyes) return handleReceiptConfirm(bot, query, mRcyes[1], mRcyes[2]);
  const mRcnr = data.match(/^trf:rcnr:(.+):(\d+):(\d+)$/);
  if (mRcnr) return handleCancelReason(bot, query, mRcnr[1], mRcnr[2], mRcnr[3]);
  const mRcno = data.match(/^trf:rcno:(.+):(\d+)$/);
  if (mRcno) return askSendBackReason(bot, query, mRcno[1], mRcno[2]);
  const mVd = data.match(/^trf:vd:([dr]):(.+)$/);
  if (mVd) return sendTransferDoc(bot, query, mVd[2], mVd[1] === 'r' ? 'receive' : 'dispatch');
  // TRF-17 — the two are disjoint because both patterns anchor the colon
  // ('trf:bnr:x' cannot match /^trf:bn:/), so order is not load-bearing here.
  // Reconcile is still tested first: if either pattern is ever loosened to a
  // startsWith, the specific one having priority is what keeps it correct.
  // TRF-18 — admin review gate callbacks.
  const mAdok = data.match(/^trf:adok:([^:]+)(?::([a-z0-9]+))?$/);
  if (mAdok) return handleReviewApprove(bot, query, mAdok[1], mAdok[2]);
  const mAdrj = data.match(/^trf:adrj:([^:]+)(?::([a-z0-9]+))?$/);
  if (mAdrj) return handleReviewSendBack(bot, query, mAdrj[1], mAdrj[2]);
  const mAdrc = data.match(/^trf:adrc:(.+)$/);
  if (mAdrc) return handleReviewReconcile(bot, query, mAdrc[1]);
  // TRF-26 — the admin's view switch (session-free, changes nothing).
  const mVw = data.match(/^trf:vw:([^:]+):([btn]):([a-z0-9]+|-)$/);
  if (mVw) return handleViewSwitch(bot, query, mVw[1], mVw[2], mVw[3]);
  const mBnr = data.match(/^trf:bnr:(.+)$/);
  if (mBnr) return reconcileBaleNumbers(bot, query, mBnr[1]);
  const mBn = data.match(/^trf:bn:(.+)$/);
  if (mBn) return showBaleNumbers(bot, query, mBn[1]);
  if (/^trf:bnx:/.test(data)) return closeBaleNumbers(bot, query);
  const mLess = data.match(/^trf:less:(.+)$/);
  if (mLess) return showInfo(bot, query, mLess[1], false);
  const mSkip = data.match(/^trf:dsk:([dr]):(.+)$/);
  if (mSkip) return skipDoc(bot, query, mSkip[1], mSkip[2]);
  const mAtt = data.match(/^trf:att:([dr]):(.+)$/);
  if (mAtt) return rearmDoc(bot, query, mAtt[1], mAtt[2]);
  const mNn = data.match(/^trf:nn:(.+)$/);
  if (mNn) return gateNotNow(bot, query, mNn[1]);
  // APC-1 Phase C — explicit continue/drop when a second Accept/Received
  // collides with an in-flight pick or photo gate.
  const mSw = data.match(/^trf:sw:(keep|go):(.+)$/);
  if (mSw) return handleBusySwitch(bot, query, mSw[1], mSw[2]);
  // Bale-picker "Not now": park the pick, restore the dispatcher's card.
  const mPickNn = data.match(/^trf:bl:nn:(.+)$/);
  if (mPickNn) {
    sessionStore.clear(String(query.from.id));
    return showActionCard(bot, query, mPickNn[1]);
  }
  const mCard = data.match(/^trf:card:(.+)$/);
  if (mCard) return showActionCard(bot, query, mCard[1]);
  // TRF-19 — same card, but ⬅ Back returns to 📋 Transfers (the list the
  // tap came from) instead of dead-ending at the menu.
  const mListCard = data.match(/^trf:lcard:(.+)$/);
  if (mListCard) return showActionCard(bot, query, mListCard[1], { backCb: 'trf:list' });
  if (data === 'trf:list') {
    await bot.answerCallbackQuery(query.id).catch(() => {});
    await showList(bot, chatId, userId, query.message.message_id);
    return true;
  }

  const session = sessionStore.get(userId);
  // TRF-26 (review, A1) — a tap of the B + t picker drawn for another line,
  // bale or search changes nothing; its toast says where the person is now.
  const btToast = session && session.type === SESSION_TYPE && session.bt && Array.isArray(session.pl)
    && data.startsWith('trf:bl:') ? btTapToast(session, data.slice('trf:bl:'.length)) : '';
  if (btToast) {
    await bot.answerCallbackQuery(query.id, { text: btToast }).catch(() => {});
    if (btToast === REREAD_TOAST) await redrawPicker(bot, chatId, userId, session);
    return true;
  }
  // EDB-4 (review) — a chip of the legacy picker (`t:<i>`, `m:<j>`) that is
  // not for the lists and the screen on display: drawn before the picker was
  // read again, in another shape, or for a step that is over.
  const revToast = session && session.type === SESSION_TYPE && !session.bt && Array.isArray(session.pl)
    && ['dispatch_pick', 'dispatch_search', 'dispatch_open', 'dispatch_confirm', 'dispatch_date', 'await_doc'].includes(session.step)
    ? legacyRevToast(session, data) : '';
  if (revToast) {
    await bot.answerCallbackQuery(query.id, { text: revToast }).catch(() => {});
    if (revToast === REREAD_TOAST) await redrawPicker(bot, chatId, userId, session);
    return true;
  }
  // TRF-26 (review, B5) — a quantity chip of the OTHER mode (a card drawn
  // before the valve changed, or another wizard's) changes nothing; it is
  // answered so the person is not left with silence.
  if (session && session.type === SESSION_TYPE
      && (session.bt ? /^trf:qty:\d+$/.test(data) : (/^trf:(qb|qt|qtyb|qtyt):\d+$/.test(data) || data === 'trf:qe' || data === 'trf:qa'))) {
    await bot.answerCallbackQuery(query.id, { text: 'That card is out of date — use the one on screen.' }).catch(() => {});
    return true;
  }
  try { await bot.answerCallbackQuery(query.id); } catch (_) { /* ignore */ }
  if (!session || session.type !== SESSION_TYPE) {
    // TRF-25 — the transfer is alive, held inside the ➕ New customer door (a
    // second tap of the button that opened it lands here): nothing to say.
    if (heldInDoor(session)) return true;
    await bot.sendMessage(chatId, '🚚 This transfer session has expired — open 📋 My Tasks to pick it up again (or Transfer Stock for a new one).');
    return true;
  }
  // APC-1 Phase C — the dispatcher/receiver chain holds PHYSICAL work
  // (ticked bales, an armed photo gate), and its chips are session-relative
  // indexes: a leftover picker card from an earlier or replaced dispatch
  // must not tick bales into the current one. Only the session's own
  // anchored card may drive these steps. Search-match messages (trf:bl:m:)
  // are the one legitimate off-anchor surface — TRF-7 sends them
  // separately. The requester-side create wizard stays un-guarded: its
  // steps carry no cross-request risk of this class.
  const DISPATCH_CHAIN_STEPS = ['dispatch_pick', 'dispatch_search', 'dispatch_open', 'dispatch_confirm', 'dispatch_date', 'await_doc', 'receive_pick'];
  if (DISPATCH_CHAIN_STEPS.includes(session.step)
      && data !== 'trf:noop' && !data.startsWith('trf:bl:m:')
      && session.flowMessageId && query.message && query.message.message_id
      && query.message.message_id !== session.flowMessageId) {
    await bot.sendMessage(chatId,
      `🚚 That card belongs to an earlier step — it was replaced. Use the current ${shortTransferRef(session.requestId || '')} card.`);
    return true;
  }

  // TRF-25 — after a Send whose answer is not known, the request can only be
  // tried again or cancelled: an edit now would raise a second transfer
  // beside one that may already be on the queue.
  if (session.pSteps && session._sendUnclear && !/^trf:(send|send:force|send:second|cancel)$/.test(data)) return true;
  if (data === 'trf:cancel') {
    // A Send still being written cannot be recalled: the order is going out,
    // so a cancelled line would be false. The send's own result lands on the
    // card instead (the receipt, or the error card with ❌ Cancel again).
    if (session._submitting) return true;
    if (session.pSteps && session._sendUnclear) {
      // Look before saying "nothing was moved": the write may have landed.
      let mine = null;
      try {
        mine = await transferService.findByIdemKey(session.idemKey);
      } catch (e) {
        await showSendUnclear(bot, chatId, userId, `It is not known yet whether it went out (${e.message}).`);
        return true;
      }
      if (mine && String(mine.status || '').toLowerCase() !== 'pending') {
        // It went out and was closed since: there is nothing left to cancel.
        const gone = closedSinceCard(mine.requestId, mine.actionJSON, String(mine.status || '').toLowerCase());
        await render(bot, chatId, userId, gone.text, gone.rows);
        sessionStore.clear(userId);
        return true;
      }
      if (mine) {
        // It did go out: it cannot be cancelled from here. Everyone is told
        // as for any Send, and the receipt says who can stop it.
        await announce(bot, userId, mine.requestId, mine.actionJSON, session);
        const receipt = await sentReceipt(userId, mine.requestId, mine.actionJSON, session, { already: true });
        await render(bot, chatId, userId,
          `${receipt.text}\n${transferPurpose.italic(`It went out before you cancelled. To stop it, ask ${session.dispatcher.name} or an admin to decline it.`)}`,
          receipt.rows);
        sessionStore.clear(userId);
        return true;
      }
    }
    // Render BEFORE clearing — the renderer is session-guarded, so the other
    // order drew nothing and left the card standing with its live buttons.
    // The session ends even when the draw fails: Cancel always drops the order.
    try {
      await render(bot, chatId, userId, '🚚 Transfer cancelled — nothing was moved.', [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]]);
    } finally {
      sessionStore.clear(userId, 'cancelled');
    }
    return true;
  }
  if (data === 'trf:back') { await stepBack(bot, chatId, userId); return true; }
  // TRF-21 — arrival picker (receive_pick only; indexes are session-relative).
  if (data.startsWith('trf:rp:')) {
    if (session.step !== 'receive_pick') return true;
    const rest = data.slice(7);
    if (rest.startsWith('t:')) {
      const it = (session._rcv || [])[parseInt(rest.slice(2), 10)];
      if (it) {
        const sel = new Set(session._rcvSel || []);
        if (sel.has(it.pkg)) sel.delete(it.pkg); else sel.add(it.pkg);
        session._rcvSel = [...sel];
        sessionStore.set(userId, session);
      }
      await showReceivePicker(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('pg:')) {
      session._rcvPage = parseInt(rest.slice(3), 10) || 0;
      sessionStore.set(userId, session);
      await showReceivePicker(bot, chatId, userId);
      return true;
    }
    if (rest === 'go') { await askReceiptDoc(bot, chatId, userId); return true; }
    return true;
  }
  // TRF-8b — typed-preload review: continue to the destination step, or
  // straight to people when the typed "to <warehouse>" already resolved it.
  if (data === 'trf:pl:go') {
    if (session.step !== 'preload_review') return true;
    if (session.to) await resolvePeople(bot, chatId, userId);
    else await showDest(bot, chatId, userId);
    return true;
  }

  const pick = (list, i) => (Array.isArray(list) ? list[i] : undefined);
  // TRF-25 — the request now carries a cart, a customer and a date from step
  // to step, so a tap left over from an EARLIER screen must change nothing:
  // a destination tapped at the confirm card would keep the customer picked
  // for the other store, a source tapped on the goods would keep the other
  // store's lines. Each picker tap is taken on its own screen only. The old
  // tile (the purpose steps switched off) is as it always was.
  const at = (...steps) => !session.pSteps || steps.includes(session.step);
  if (data.startsWith('trf:wh:')) {
    if (!at('source')) return true;
    const w = pick(session._whs, parseInt(data.slice(7), 10));
    if (w) { session.from = w; session._dgPage = 0; sessionStore.set(userId, session); await showDesigns(bot, chatId, userId); }
    return true;
  }
  if (data.startsWith('trf:dgpg:')) {
    // PGN-1 — a page of the design list, redrawn in place.
    if (session.step !== 'design') return true;
    session._dgPage = parseInt(data.slice(9), 10) || 0;
    sessionStore.set(userId, session);
    await showDesigns(bot, chatId, userId);
    return true;
  }
  if (data.startsWith('trf:dg:')) {
    if (!at('design')) return true;
    const d = pick(session._designs, parseInt(data.slice(7), 10));
    if (d) { session.design = d; sessionStore.set(userId, session); await showShades(bot, chatId, userId); }
    return true;
  }
  if (data.startsWith('trf:sh:')) {
    if (!at('shade')) return true;
    const s = pick(session._shades, parseInt(data.slice(7), 10));
    if (s !== undefined) { session.shade = s; sessionStore.set(userId, session); await showQty(bot, chatId, userId); }
    return true;
  }
  // TRF-26 — the B + t quantity screen (spec 3.1): choose bales (qb) and
  // thans (qt), ➕ Add (qa); ✅ Everything (qe); one kind only adds at once
  // (qtyb / qtyt). Taken on the quantity screen only, against what it showed.
  if (/^trf:(qb|qt|qtyb|qtyt):\d+$/.test(data) || data === 'trf:qe' || data === 'trf:qa') {
    if (!session.bt || session.step !== 'qty') return true;
    const free = session._qFree || { bales: 0, thans: 0 };
    const [, verb, raw] = data.match(/^trf:(\w+)(?::(\d+))?$/);
    const n = parseInt(raw, 10) || 0;
    if (verb === 'qb' || verb === 'qt') {
      if (verb === 'qb' && n <= free.bales) session._qb = n;
      if (verb === 'qt' && n <= free.thans) session._qt = n;
      sessionStore.set(userId, session);
      await showQtyBt(bot, chatId, userId);
      return true;
    }
    if (verb === 'qe') { await takeQtyBt(bot, chatId, userId, session, free.bales, free.thans); return true; }
    if (verb === 'qa') { await takeQtyBt(bot, chatId, userId, session, session._qb || 0, session._qt || 0); return true; }
    // A one-kind chip: only the kind that screen offered.
    if (verb === 'qtyb' && !free.thans) await takeQtyBt(bot, chatId, userId, session, n, 0);
    if (verb === 'qtyt' && !free.bales) await takeQtyBt(bot, chatId, userId, session, 0, n);
    return true;
  }
  if (data.startsWith('trf:qty:')) {
    // TRF-26 — the bales-only chips are not drawn on a B + t screen.
    if (session.bt) return true;
    const n = parseInt(data.slice(8), 10);
    if (!(n > 0 && n <= session.availBales)) return true;
    if (session.pSteps) {
      // TRF-25 — the quantity joins the request's cart. Only the quantity
      // screen itself may add: a second tap of the same chip adds nothing.
      if (session.step !== 'qty' || !session.design || session.shade === undefined) return true;
      addToCart(session, session.design, session.shade, n);
      delete session.shade; delete session.qty;
    } else {
      session.qty = n;
    }
    sessionStore.set(userId, session);
    await showDest(bot, chatId, userId);
    return true;
  }
  // TRF-25 — the goods screen: add more, another design, remove a line.
  if (data === 'trf:more') {
    if (!session.pSteps || session.cartOrigin || session.step !== 'dest') return true;
    if (cartLines(session).length >= LINES_MAX) return true;
    await showAddMore(bot, chatId, userId);
    return true;
  }
  if (data === 'trf:another') {
    if (!addingMore(session) || session.step !== 'shade') return true;
    session._dgPage = 0; sessionStore.set(userId, session);
    await showDesigns(bot, chatId, userId);
    return true;
  }
  if (data === 'trf:rm') {
    if (!session.pSteps || session.cartOrigin || session.step !== 'dest' || cartLines(session).length < 2) return true;
    await showRemove(bot, chatId, userId);
    return true;
  }
  if (data.startsWith('trf:rm:')) {
    if (!session.pSteps || session.step !== 'remove') return true;
    removeLine(session, parseInt(data.slice(7), 10));
    sessionStore.set(userId, session);
    await showDest(bot, chatId, userId);
    return true;
  }
  // TRF-25 — who is it for, and by when.
  if (data.startsWith('trf:u:')) {
    if (!session.pSteps) return true;
    return purposeUi.handle(bot, query, session, data.slice(6));
  }
  if (data.startsWith('trf:dest:')) {
    if (!at('dest')) return true;
    const w = pick(session._dests, parseInt(data.slice(9), 10));
    // WH-R1 — a chip of a list drawn before the store was removed.
    if (w && whReg().isIn(await whReg().removedSet('lenient'), w)) {
      await showDest(bot, chatId, userId, { note: `🔒 ${whReg().mdName(w)} was removed. Pick another warehouse.\n\n` });
      return true;
    }
    if (w) { session.to = w; sessionStore.set(userId, session); await resolvePeople(bot, chatId, userId); }
    return true;
  }
  if (data.startsWith('trf:dp:') || data.startsWith('trf:rc:')) {
    if (!at(data.startsWith('trf:dp:') ? 'dispatcher' : 'receiver')) return true;
    const u = pick(session._people, parseInt(data.split(':')[2], 10));
    if (u) {
      if (data.startsWith('trf:dp:')) session.dispatcher = u; else session.receiver = u;
      sessionStore.set(userId, session);
      await resolvePeople(bot, chatId, userId);
    }
    return true;
  }
  if (data === 'trf:send') { await submit(bot, chatId, userId); return true; }
  if (data === 'trf:send:force') { await submit(bot, chatId, userId, { force: true }); return true; }
  // TRF-25 (decision 2 b) — an employee's marked second order for another customer.
  if (data === 'trf:send:second') { await submit(bot, chatId, userId, { second: true }); return true; }
  if (data === 'trf:back:confirm') {
    // ⬅ Back on the card that refuses a second order: only from there.
    if (!at('confirm')) return true;
    await showConfirm(bot, chatId, userId);
    return true;
  }

  // TRF-16 — departure-date picker (session-backed, dispatch chain only).
  if (data === 'trf:noop') return true;
  if (data === 'trf:dq') {
    if (!['dispatch_pick', 'dispatch_confirm', 'dispatch_date'].includes(session.step)) return true;
    await showDepartureDates(bot, chatId, userId);
    return true;
  }
  if (data.startsWith('trf:dm:')) {
    if (session.step !== 'dispatch_date') return true;
    await showDepartureCalendar(bot, chatId, userId, data.slice('trf:dm:'.length));
    return true;
  }
  if (data.startsWith('trf:dd:')) {
    if (session.step !== 'dispatch_date') return true;
    await applyDepartureDate(bot, chatId, userId, data.slice('trf:dd:'.length));
    return true;
  }

  // Dispatcher bale picker (session-backed; anchored on the DM card).
  if (data.startsWith('trf:bl:')) {
    if (session.step === 'dispatch_date' && data === 'trf:bl:bk') {
      await showDispatchConfirm(bot, chatId, userId);
      return true;
    }
    const atGate = session.step === 'await_doc' && session.gate && session.docKind === 'dispatch';
    // "Back to bales" on the photo-gate prompt → return to the review screen.
    if (atGate) {
      if (data === 'trf:bl:bk') await showDispatchConfirm(bot, chatId, userId);
      return true;
    }
    if (!['dispatch_pick', 'dispatch_confirm', 'dispatch_search', 'dispatch_open'].includes(session.step)) return true;
    const rest = data.slice('trf:bl:'.length);
    // TRF-26 — the taps of the B + t picker, routed BEFORE the search guard
    // below (a search result opens an opened bale). The opened-bale screen
    // takes its own taps only; a legacy picker takes none of these.
    if (session.bt) {
      if (await handlePickBt(bot, chatId, userId, session, rest)) return true;
      if (session.step === 'dispatch_open' || /^t:/.test(rest)) return true;
    } else if (session.step === 'dispatch_open') {
      return true;
    }
    // TRF-7 — bale-number search: open prompt / toggle a match / back to grid.
    if (rest === 'sr') { await showBaleSearchPrompt(bot, chatId, userId); return true; }
    if (rest === 'bks') {
      session.step = 'dispatch_pick';
      sessionStore.set(userId, session);
      await showBalePicker(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('m:')) {
      if (session.step !== 'dispatch_search') return true;
      const line = session.pl[session.idx];
      const pkg = (session._matches || [])[parseInt(rest.slice(2), 10)];
      if (pkg !== undefined) {
        const at = line.sel.indexOf(pkg);
        // EDB-3 — held by a waiting bale switch: the card says so. Asked again
        // at the tap, because the switch may have been decided since.
        if (at < 0 && await heldTap(bot, chatId, userId, session, pkg)) return true;
        if (at >= 0) line.sel.splice(at, 1);              // untick
        else if (line.sel.length < line.qty) line.sel.push(pkg); // tick
        else { line.sel.shift(); line.sel.push(pkg); }    // at cap → swap oldest
        sessionStore.set(userId, session);
        await showBaleSearchResults(bot, chatId, userId);
      }
      return true;
    }
    if (session.step === 'dispatch_search') return true; // grid actions need the grid
    if (rest.startsWith('t:')) {
      const line = session.pl[session.idx];
      const pkg = line.cands[parseInt(rest.slice(2), 10)];
      if (pkg !== undefined) {
        const at = line.sel.indexOf(pkg);
        // EDB-3 — held by a waiting bale switch: the card says so. Asked again
        // at the tap, because the switch may have been decided since.
        if (at < 0 && await heldTap(bot, chatId, userId, session, pkg)) return true;
        if (at >= 0) line.sel.splice(at, 1);              // deselect
        else if (line.sel.length < line.qty) line.sel.push(pkg); // add
        else { line.sel.shift(); line.sel.push(pkg); }    // at cap → swap oldest
        sessionStore.set(userId, session);
        await showBalePicker(bot, chatId, userId);
      }
      return true;
    }
    if (rest === 'nx') {
      const next = nextChoiceIdx(session, session.idx);
      if (next === -1) { await showDispatchConfirm(bot, chatId, userId); }
      else { session.idx = next; sessionStore.set(userId, session); await showBalePicker(bot, chatId, userId); }
      return true;
    }
    if (rest === 'pv') {
      const prev = prevChoiceIdx(session, session.idx);
      if (prev !== -1) { session.idx = prev; sessionStore.set(userId, session); await showBalePicker(bot, chatId, userId); }
      return true;
    }
    if (rest === 'auto') {
      // TRF-15 — legacy button on an old card: auto-pick no longer exists.
      await showBalePicker(bot, chatId, userId);
      return true;
    }
    if (rest === 'bk') {
      const prev = prevChoiceIdx(session, session.pl.length);
      session.step = 'dispatch_pick';
      if (prev !== -1) session.idx = prev;
      sessionStore.set(userId, session);
      await showBalePicker(bot, chatId, userId);
      return true;
    }
    if (rest === 'go') { await askDispatchDoc(bot, chatId, userId); return true; }
    return true;
  }

  return false;
}

module.exports = {
  start,
  startFromText,
  cartTransferButton, cartTransferText, // TRF-26 — the Supply Request cart read as a transfer
  setNewCustomerDoor, // TRF-25 — the controller hands in the ➕ New customer door
  resumeWhoFor, resumeNameLater, resumeAfterNewCustomer, // TRF-25 — the door hands the transfer back
  // TRF-25 — one line to the people on a transfer whose new customer was decided
  tellCustomerDecision: (bot, row, outcome, exceptId) => factsUi.tellCustomerDecision(bot, row, outcome, exceptId),
  settleCustomerNotice, // TRF-25 — the same line, owed by a transfer somebody opens or the reminder meets
  showList,
  handleCallback,
  handleFile,
  handleText,
  showActionCard,
  myQueueSection,
  _internals: {
    candidatesFor, resolvePeople, submit, announce, handleAction, startPrefilled,
    parseTypedTransfer, typedBaleMap, typedHits,
    startDispatchPicker, askDispatchDoc, completeDispatch, completeReceipt,
    receiptReviewOn, receiptReviewCard, sendReceiptReviewCards, showReceiptReview, handleReceiptConfirm, // TRF-22
    RECEIPT_CANCEL_REASONS, // TRF-24
    armDocGate, gateNotNow, showInfo, promptForDoc, handleFile,
    docRows, sendTransferDoc, balesChipRow, showBaleNumbers, reconcileBaleNumbers,
    buildBaleBreakdown, baleCardRows, effectiveBales, ensureLineBales,
    buildAdminReviewCard, sendAdminReviewCards,
    handleReviewApprove, handleReviewSendBack, handleReviewReconcile,
    linesBlock, dispatchedBlock, fitBales, fitBalesAt, balesWithin, captionBales, captionLead, splitForMessages, headOf, compactOf, designHead, receiptLine,
    startReceivePicker, showReceivePicker, askReceiptDoc, refreshCard,
    detailCard, shortCard, showActionCard, dispatcherCard, receiverCard, SESSION_TYPE,
    waitingLine, waitedFor, stateLabel, pushStatus,
    sendReceiverHeadsUp, // TRF-25
    purposeSteps, purposeUi, factsUi, sentReceipt, LINES_MAX, qtyChipValues, addToCart, undoLastAdd, removeLine, cartPeek, // TRF-25
    looseThans, looseThansOn, typedLinesBt, startCartBt, qtyOf, mismatchWords, cartPreview, containerView, // TRF-26
  },
};
