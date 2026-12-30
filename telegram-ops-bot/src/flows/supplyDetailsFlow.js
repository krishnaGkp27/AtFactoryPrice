'use strict';

/**
 * src/flows/supplyDetailsFlow.js — 📦 Supply Details → 🏭 Warehouse wise:
 * what one warehouse supplied, by design (SFS-2, the owner's sketch of
 * 29-Dec-2026, which is the contract):
 *
 *   1. pick_warehouse — warehouses that have supplied (most recent first)
 *   2. pick_design    — the designs sold from it, most supplied first
 *   3. design_dates   — that design's supply dates, OLDEST first ("7 Feb
 *                       2t"), "Show in Bales + thans" and "Next" side by
 *                       side under them
 *   4. design_day     — who took it that day, thans per shade
 *
 *   📆 Pick dates (pick_dates) narrows 2 and 3 to a duration: the start day,
 *   then the end day, on the Sales Report's month grid. Every chip, header
 *   and total then counts that duration only; All dates clears it. (Owner,
 *   the same day, of a button to the older list of all dates: "what is the
 *   purpose of it … I am already been shown the design followed by supplies
 *   made on all dates? Instead of this let us use date picker" — so SDD-1's
 *   date → customer list and its document check went; both stay in
 *   📒 Customer Supplies, and a store's days in 🏬 Store Sales.)
 *
 * Read-only: groupings, at the tap, of the sold Inventory rows every supply
 * report reads (`inventoryRepository.getSoldRows`). A than that came back is
 * no longer sold and drops off. Nothing is written, no column, no Setting.
 *
 * UNITS (BUSINESS_RULES 6c). Thans first, in EVERY warehouse: one sold row
 * is 1t. The switch counts packages: a bale is 1B when one customer took
 * every than of it on one date from this warehouse, else its thans. That is
 * worked out per supply and added up, so a chip, the header it opens, the
 * lines of the card and its total always say the same.
 *
 * Callback namespace `sdd:*` (a button carries where it leads, so a double
 * tap does nothing twice):
 *   sdd:w:<i>     a warehouse (index into session._whs)
 *   sdd:g:<i>     a design (index into session._designs) · sdd:gp:<n> a page
 *   sdd:e:<i>     a date   (index into session._ddays)   · sdd:ep:<n> a page
 *   sdd:cp:<n>    a page of a long date card
 *   sdd:u:<b|t>   the switch: the view it leads to
 *   sdd:ks        📆 the start grid · sdd:ks:dm:<YYYY-MM> · sdd:ks:dd:<ISO>
 *   sdd:ke:<ISO>:dm:… · sdd:ke:<ISO>:dd:<ISO>  the end grid; the start day
 *                 rides the button
 *   sdd:kx        leave the grid · sdd:ka  All dates
 *   sdd:to:<step> ⬅ back to a screen · sdd:close  end the flow
 *   sdd:retry     draw the screen again after a stock read that failed
 * A tap with no session (it expired, or the bot restarted) opens the
 * warehouse list; one from an older card draws the current screen again.
 */

const sessionStore = require('../utils/sessionStore');
const { makeRenderer, rowsFor } = require('../utils/flowKit');
const inventoryRepository = require('../repositories/inventoryRepository');
const unitDisplayService = require('../services/unitDisplayService');
const approvalCards = require('../services/approvalCards');
const { baleGroupKey, cmpNumericAware } = require('../utils/inventoryPickers');
const { normalizeSalesDate } = require('../utils/dates');
const { lagosISO } = require('../utils/dateCalendar');
const dateRange = require('../utils/dateRange');
const pager = require('../utils/listPager');
const shadeWords = require('../utils/shadeWords');
const { joinWithin } = require('../utils/textBudget');
const auth = require('../middlewares/auth');
const logger = require('../utils/logger');

const SESSION_TYPE = 'supply_details_flow';
const { closeRow } = rowsFor('sdd');
const render = makeRenderer();

const CHIPS_PER_PAGE = 12;
const CHIP_ROWS = 7;        // rows of chips a page may take
const HALF_WIDTH = 21;      // characters a half-width button shows on the owner's phone
const CARD_LINES = 20;      // shade lines on one page of a date card
const CARD_ROOM = 3300;     // characters those lines may take (a message holds 4,096)
const NUMBERS_ROOM = 2800;  // characters of bale numbers on one line

/* ───────────────────────────── words ───────────────────────────── */

const str = (v) => String(v == null ? '' : v).trim();
const upper = (v) => str(v).toUpperCase();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Legacy-Markdown escape for sheet text OUTSIDE an entity (never `]`: its backslash would print). */
const mdEsc = (v) => str(v).replace(/[*_`[]/g, '\\$&');

/** Sheet text inside `*bold*`: nothing is escaped there, only a `*` must close and reopen it. */
const bold = (v) => `*${(str(v) || '—').replace(/\*/g, '*\\**')}*`;

/** `1,234.5` — the yards of some rows. */
function yardsOf(rows) {
  const sum = rows.reduce((a, r) => a + (Number(r.yards) || 0), 0);
  return (Math.round(sum * 100) / 100).toLocaleString('en-NG');
}

/** Is this day key a calendar day (else it is a cell nobody could read, kept as typed)? */
const isDay = (day) => !!day && normalizeSalesDate(day) === day;

/** Oldest first; a cell that is not a date goes last, as typed. */
function byDay(a, b) {
  if (isDay(a) !== isDay(b)) return isDay(a) ? -1 : 1;
  return a.localeCompare(b);
}

/** `07 Feb` · `07 Feb 26` ('short') · `07 Feb 2026` ('full'); anything that is not a day as typed. */
function dayText(day, year) {
  if (!isDay(day)) return day;
  const full = dateRange.dayLabel(day, true);
  if (year === 'full') return full;
  return year === 'short' ? `${full.slice(0, 6)} ${full.slice(-2)}` : full.slice(0, 6);
}

/* ───────────────────────────── counting ───────────────────────────── */

/** Rows into lists by key, in the order the keys are first met. */
function groupBy(rows, keyOf) {
  const by = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return by;
}

/**
 * Whole bales and loose thans of any number of supplies. Each supply (one
 * customer on one date) is counted by itself, then added: a bale two people
 * shared, or one person took on two dates, is never a B anywhere.
 */
function countPackages(rows, roster) {
  const sum = { bales: 0, thans: 0 };
  for (const supply of groupBy(rows, (r) => `${r.day}\u0000${upper(r.soldTo)}`).values()) {
    const c = unitDisplayService.countQty(supply, { received: true, roster });
    sum.bales += c.bales;
    sum.thans += c.thans;
  }
  return sum;
}

/** `49t`, or `3B + 34t` when the switch stands on bales + thans. */
function qty(rows, session, roster) {
  if (session.unit !== 'b') return `${rows.length}t`;
  return unitDisplayService.formatCounts({ ...countPackages(rows, roster), empty: '0t' });
}

const warehouseOf = (r) => str(r.warehouse) || '—';
const designKey = (r) => upper(r.design) || '—';

/**
 * The stock behind a screen, one read: `every` sold row (each with its `day`),
 * `sold` = what the chosen warehouse supplied inside the chosen duration, and
 * every bale's number of thans. A date cell nobody could read belongs to no
 * duration: it is listed, as typed, under All dates; `undated` is what a
 * duration leaves out, and the screen says so.
 */
async function load(session) {
  const roster = unitDisplayService.buildBaleRoster(await inventoryRepository.getAll());
  const every = (await inventoryRepository.getSoldRows()).map((r) => {
    const iso = normalizeSalesDate(r.soldDate);
    return { ...r, day: iso || str(r.soldDate), dated: !!iso };
  });
  const mine = every.filter((r) => upper(warehouseOf(r)) === upper(session.warehouse));
  // The calendar reaches back to this warehouse's first supply.
  session._first = mine.reduce((a, r) => (r.dated && (!a || r.day < a) ? r.day : a), '');
  const { range } = session;
  if (!range) return { every, roster, sold: mine, undated: [] };
  return { every, roster, sold: mine.filter((r) => r.dated && r.day >= range.from && r.day <= range.to), undated: mine.filter((r) => !r.dated) };
}

/* ───────────────────────────── buttons ───────────────────────────── */

/** Two chips a row; one too long for half the width takes a row of its own. */
function chipRows(chips) {
  const rows = [];
  let pair = [];
  for (const chip of chips) {
    if ([...chip.text].length > HALF_WIDTH) {
      if (pair.length) rows.push(pair);
      rows.push([chip]);
      pair = [];
      continue;
    }
    pair.push(chip);
    if (pair.length === 2) { rows.push(pair); pair = []; }
  }
  if (pair.length) rows.push(pair);
  return rows;
}

/** The page asked for (clamped), at most CHIPS_PER_PAGE chips in CHIP_ROWS rows. Every chip is on a page. */
function chipPage(chips, asked) {
  const pages = [];
  let cur = [];
  for (const chip of chips) {
    if (cur.length && (cur.length >= CHIPS_PER_PAGE || chipRows([...cur, chip]).length > CHIP_ROWS)) {
      pages.push(cur);
      cur = [];
    }
    cur.push(chip);
  }
  pages.push(cur);
  const page = Math.min(Math.max(0, Number(asked) || 0), pages.length - 1);
  return { page, pages: pages.length, rows: chipRows(pages[page]) };
}

/**
 * The owner's row under the chips: the switch on the left, Next on the right.
 * On the last page Back takes the left. Between them, and whenever Last is
 * there too, the switch has the row below. Last comes with a third page:
 * oldest first puts the newest supply at the end.
 */
function controlRows(session, pg, callbackFor) {
  const toBales = session.unit !== 'b';
  const sw = { text: toBales ? 'Show in bales + thans' : 'Show in thans', callback_data: `sdd:u:${toBales ? 'b' : 't'}` };
  const nav = pager.navRow(pg, callbackFor);
  if (pg.pages > 2 && pg.page < pg.pages - 2) nav.push({ text: 'Last ⏭', callback_data: callbackFor(pg.pages - 1) });
  if (!nav.length) return [[sw]];
  if (nav.length > 1) return [nav, [sw]];
  return [pg.page === 0 ? [sw, nav[0]] : [nav[0], sw]];
}

/** 📆 the duration: the picker, and the way back to everything once one is set. */
const datesRow = (session) => [
  { text: '📆 Pick dates', callback_data: 'sdd:ks' },
  ...(session.range ? [{ text: 'All dates', callback_data: 'sdd:ka' }] : []),
];

/** The chosen duration as a line of the header, or nothing. */
function rangeLine(session) {
  const { range } = session;
  if (!range) return '';
  return `📆 ${range.from === range.to ? dayText(range.from, 'full') : dateRange.rangeLabel(range.from, range.to)}\n`;
}

/** What a duration cannot count, said in the header; nothing when every date can be read. */
const undatedLine = (rows, session, roster) => (rows.length ? `_${qty(rows, session, roster)} with no readable date, not counted here_\n` : '');

/** `on this date` for a one-day duration, else `on these dates`. */
const onDates = ({ range }) => (range.from === range.to ? 'on this date' : 'on these dates');

const exitRow = (label, step) => [{ text: label, callback_data: `sdd:to:${step}` }, { text: '❌ Close', callback_data: 'sdd:close' }];

/* ───────────────────────────── the screens ───────────────────────────── */

/** The warehouses that have supplied, the most recent supplier first. */
async function warehousesScreen(session, { every }) {
  session._whs = [...groupBy(every, (r) => upper(warehouseOf(r))).values()]
    .map((rows) => ({ name: warehouseOf(rows[0]), last: rows.reduce((a, r) => (r.dated && r.day > a ? r.day : a), '') }))
    .sort((a, b) => b.last.localeCompare(a.last) || a.name.localeCompare(b.name))
    .map((w) => w.name);
  if (!session._whs.length) {
    return { text: '📦 *Supply Details*\n\n_No supplies recorded yet._', rows: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] };
  }
  const { reopened } = session;
  session.reopened = false;
  return {
    text: `📦 *Supply Details*\n\n_${reopened ? 'That card had expired. ' : ''}Pick a warehouse to see its designs._`,
    rows: [
      ...session._whs.map((w, i) => [{ text: `🏭 ${w}`, callback_data: `sdd:w:${i}` }]),
      closeRow(),
      [{ text: '🏠 Back to menu', callback_data: 'act:__back__' }],
    ],
  };
}

const warehouseHead = (session) => `📦 *Supply Details* — ${bold(session.warehouse)}\n`;
const designHead = (session) => `🧵 ${bold(session.design.name)} · ${bold(session.warehouse)}\n`;

/** The designs this warehouse has supplied, most supplied first. */
async function designsScreen(session, { sold, undated, roster }) {
  const head = warehouseHead(session) + rangeLine(session);
  const left = undatedLine(undated, session, roster);
  if (!sold.length) {
    return session.range
      ? { text: `${head}${left}\n_Nothing was supplied from here ${onDates(session)}._`, rows: [datesRow(session), exitRow('⬅ Warehouses', 'pick_warehouse')] }
      : { text: `${head}\n_Nothing is recorded as supplied from here any more._`, rows: [exitRow('⬅ Warehouses', 'pick_warehouse')] };
  }
  const list = [...groupBy(sold, designKey)]
    .map(([key, rows]) => ({ key, name: str(rows[0].design) || '—', rows }))
    .sort((a, b) => b.rows.length - a.rows.length || cmpNumericAware(a.name, b.name));
  session._designs = list.map(({ key, name }) => ({ key, name }));
  const pg = chipPage(list.map((d, i) => ({ text: `${d.name} (${qty(d.rows, session, roster)})`, callback_data: `sdd:g:${i}` })), session.designPage);
  session.designPage = pg.page;
  return {
    text: `${head}${plural(list.length, 'design')} · ${qty(sold, session, roster)} · all containers\n${left}\n`
      + `_Most supplied first${pager.pageSuffix(pg)}_`,
    rows: [
      ...pg.rows,
      ...controlRows(session, pg, (n) => `sdd:gp:${n}`),
      datesRow(session),
      exitRow('⬅ Warehouses', 'pick_warehouse'),
    ],
  };
}

/** The dates one design went out on, oldest first. */
async function datesScreen(session, { sold, undated, roster }) {
  const mine = sold.filter((r) => designKey(r) === session.design.key);
  const head = designHead(session) + rangeLine(session);
  const by = groupBy(mine, (r) => r.day);
  const days = [...by.keys()].sort(byDay);
  session._ddays = days;
  const left = undatedLine(undated.filter((r) => designKey(r) === session.design.key), session, roster);
  if (!days.length) {
    return session.range
      ? { text: `${head}${left}\n_Nothing of this design was supplied from here ${onDates(session)}._`, rows: [datesRow(session), exitRow('⬅ Designs', 'pick_design')] }
      : { text: `${head}\n_Nothing here any more — it may have been returned._`, rows: [exitRow('⬅ Designs', 'pick_design')] };
  }
  const real = days.filter(isDay);
  // The year is on the chips as soon as the header, or the dates, hold two.
  const ends = session.range ? [session.range.from, session.range.to] : [];
  const year = new Set([...real, ...ends].map((d) => d.slice(0, 4))).size > 1 ? 'short' : '';
  let span = ''; // the chosen duration is already in the header
  if (!session.range && real.length === 1) span = `\n${dayText(real[0], 'full')}`;
  if (!session.range && real.length > 1) span = `\n${dateRange.rangeLabel(real[0], real[real.length - 1])}`;
  const pg = chipPage(days.map((d, i) => ({ text: `${dayText(d, year)} · ${qty(by.get(d), session, roster)}`, callback_data: `sdd:e:${i}` })), session.datePage);
  session.datePage = pg.page;
  return {
    text: `${head}${qty(mine, session, roster)} on ${plural(days.length, 'date')}${span}\n${left}\n_Oldest first${pager.pageSuffix(pg)}_`,
    rows: [...pg.rows, ...controlRows(session, pg, (n) => `sdd:ep:${n}`), datesRow(session), exitRow('⬅ Designs', 'pick_design')],
  };
}

/** `6101, 6104` — the bales some thans came out of; a than with no printed number is a `?`. */
function baleNumbers(rows) {
  const by = new Map();
  for (const r of rows) by.set(str(r.packageNo) ? baleGroupKey(r) : '', str(r.packageNo) || '?');
  return joinWithin([...by.values()].sort(cmpNumericAware).map(mdEsc), NUMBERS_ROOM);
}

/**
 * One customer's lines on a date card: a line a shade (and a container, when
 * the date holds two: their colour lists and bale numbers differ). In bales +
 * thans a whole bale of several colours is ONE line, so the lines add up to
 * the total; its colours are in the thans view.
 */
function customerLines(rows, { session, roster, namesOf, boxes }) {
  const shadeKey = (r) => (shadeWords.isNoShade(r.shade) ? '' : upper(r.shade));
  const tag = (r) => (boxes.length > 1 ? ` · ${mdEsc(r.arrivalBatch) || 'no container'}` : '');
  const line = (word, g) => ` ${mdEsc(word)} · *${qty(g, session, roster)}* (${baleNumbers(g)})${tag(g[0])}`;
  const several = new Set();
  if (session.unit === 'b') {
    for (const bale of groupBy(rows.filter((r) => str(r.packageNo)), baleGroupKey).values()) {
      if (new Set(bale.map(shadeKey)).size > 1 && countPackages(bale, roster).bales === 1) bale.forEach((r) => several.add(r));
    }
  }
  const byBox = (a, b) => cmpNumericAware(str(a[0].arrivalBatch), str(b[0].arrivalBatch));
  const oneShade = [...groupBy(rows.filter((r) => !several.has(r)), (r) => `${shadeKey(r)}\u0000${upper(r.arrivalBatch)}`).values()]
    .sort((a, b) => cmpNumericAware(shadeKey(a[0]), shadeKey(b[0])) || byBox(a, b))
    .map((g) => line(shadeKey(g[0]) ? approvalCards.shadeHeading(str(g[0].shade), namesOf.get(upper(g[0].arrivalBatch))) : shadeWords.MIXED, g));
  const multi = [...groupBy([...several], (r) => upper(r.arrivalBatch)).values()].sort(byBox).map((g) => line('Multi-colour', g));
  return [...oneShade, ...multi];
}

/** Who took one design on one date, shade by shade. */
async function dayScreen(session, { sold, roster }) {
  const mine = sold.filter((r) => designKey(r) === session.design.key && r.day === session.dday);
  const boxes = [...new Map(mine.map((r) => [upper(r.arrivalBatch), str(r.arrivalBatch)])).values()].sort(cmpNumericAware);
  const ship = boxes.some(Boolean) ? ` · 🚢 ${boxes.map((b) => mdEsc(b) || 'no container').join(' + ')}` : '';
  const head = `${designHead(session)}📅 ${bold(dayText(session.dday, 'full'))}${ship}\n`;
  if (!mine.length) return { text: `${head}\n_Nothing here any more — it may have been returned._`, rows: [exitRow('⬅ Dates', 'design_dates')] };

  const namesOf = new Map();
  for (const b of boxes) namesOf.set(upper(b), await approvalCards.shadeNamesFor(str(mine[0].design), b));
  const customers = [...groupBy(mine, (r) => upper(r.soldTo)).values()]
    .sort((a, b) => b.length - a.length || str(a[0].soldTo).localeCompare(str(b[0].soldTo)));
  const items = customers.flatMap((rows, who) => {
    const title = `👤 ${bold(rows[0].soldTo)}`;
    const total = customers.length > 1 ? ` · ${qty(rows, session, roster)}` : '';
    return customerLines(rows, { session, roster, namesOf, boxes }).map((text, i) => ({ who, first: i === 0, title, total, text }));
  });
  // A long date continues on further pages, never cut; a customer whose
  // lines run over is named again at the top of the next one.
  const opening = (it) => `\n${it.title}${it.total}\n`;
  const pg = pager.paginateWithin(items.map((it) => (it.first ? opening(it) : '') + it.text), session.cardPage, CARD_LINES, CARD_ROOM);
  session.cardPage = pg.page;
  const shown = items.slice(pg.start, pg.start + pg.items.length);
  const body = shown.map((it, i) => (it.first ? opening(it) : (i === 0 ? `\n${it.title} (continued)\n` : '')) + it.text).join('\n');
  const page = pager.pageLine(pg);
  return {
    text: `${head}${body}\n\nTotal: *${qty(mine, session, roster)}* · ${yardsOf(mine)} yds${page ? `\n_${page}_` : ''}`,
    rows: [...controlRows(session, pg, (n) => `sdd:cp:${n}`), exitRow('⬅ Dates', 'design_dates')],
  };
}

/**
 * 📆 The month grid (utils/dateRange, the Sales Report's own): the start day,
 * then the end day with every day before the start inert. The start day rides
 * the end grid's buttons, so a double tap on it never picks the end as well.
 */
function gridScreen(session, ym, from) {
  const today = lagosISO(0);
  const head = session.gridOf === 'design_dates' ? designHead(session) : warehouseHead(session);
  const rows = dateRange.rangeGridRows(from ? `sdd:ke:${from}` : 'sdd:ks', ym || (from || today).slice(0, 7), from, {
    maxDaysBack: Math.max(1, dateRange.dayNo(today) - dateRange.dayNo(session._first || today)),
    // Back from the end day: the start grid again, in the month that was reached.
    tail: [{ text: '⬅ Back', callback_data: from ? `sdd:ks:dm:${from.slice(0, 7)}` : 'sdd:kx' }, { text: '🏠 Menu', callback_data: 'act:__back__' }],
  });
  return { text: `${head}\n${from ? `From ${dayText(from, 'full')} — to which date? Tap a day.` : 'From which date? Tap a day.'}`, rows };
}

/* ───────────────────────────── drawing ───────────────────────────── */

const SCREENS = { pick_warehouse: warehousesScreen, pick_design: designsScreen, design_dates: datesScreen, design_day: dayScreen };

/** The card for a stock read that failed: a way to try again, never a zero. */
const UNREADABLE = {
  text: '⚠️ The supplies could not be read just now.\n\n_Try again in a moment._',
  rows: [[{ text: '🔄 Try again', callback_data: 'sdd:retry' }], [{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]],
};

/** The screen asked for, or the nearest one above it that the session can draw. */
function reachable(session, step) {
  if (!SCREENS[step] || !session.warehouse) return 'pick_warehouse';
  if (!session.design && (step === 'design_dates' || step === 'design_day')) return 'pick_design';
  return step === 'design_day' && session.dday === undefined ? 'design_dates' : step;
}

let _turn = 0;
/** Each tap that draws takes a turn; a slower one that comes back late sees it is not the last. */
function takeTurn(userId, session) {
  _turn += 1;
  const mine = _turn;
  session._turn = mine;
  return () => (sessionStore.get(userId) || {})._turn === mine;
}

/**
 * Draw a screen for the warehouse, design and date the session holds. A read
 * that comes back after another tap, or after Close, draws nothing: the later
 * tap has the card.
 * @param {object} bot
 * @param {number|string} chatId
 * @param {string} userId
 * @param {string} step a key of SCREENS
 */
async function draw(bot, chatId, userId, step) {
  const session = sessionStore.get(userId);
  if (!session) return;
  session.step = reachable(session, step);
  const stillMine = takeTurn(userId, session);
  let stock = null;
  try { stock = await load(session); } catch (e) { logger.warn(`supplyDetailsFlow: stock read failed (${e.message})`); }
  if (!stillMine()) return;
  const screen = stock ? await SCREENS[session.step](session, stock) : UNREADABLE;
  if (!stillMine()) return;
  sessionStore.set(userId, session);
  await render(bot, chatId, userId, screen.text, screen.rows);
}

/** A fresh session: thans first, every date, on the message it is drawn on. */
const newSession = (messageId) => ({
  type: SESSION_TYPE, step: 'pick_warehouse', flowMessageId: messageId || null,
  startedAt: new Date().toISOString(),
  ttlMs: 15 * 60 * 1000, // read-only browsing, comfortable clock
  warehouse: '', unit: 't', range: null,
});

async function start(bot, chatId, userId, messageId = null) {
  if (!auth.isAdmin(userId) && !auth.isEmployee(userId)) {
    try { await bot.sendMessage(chatId, '📦 Supply Details is available to employees and admins.'); } catch (_) { /* best effort */ }
    return;
  }
  sessionStore.set(userId, newSession(messageId));
  await draw(bot, chatId, userId, 'pick_warehouse');
}

/* ───────────────────────────── taps ───────────────────────────── */

/** One tap on the calendar: open it, a month, the start day, or the end day. */
async function onGrid(bot, chatId, userId, session, data) {
  const [, , start, verb, value] = /^sdd:(ks|ke:([\d-]+))(?::(dd|dm):([\d-]+))?$/.exec(data) || [];
  let from = isDay(start) ? start : null;
  if (verb === 'dd' && isDay(value)) {
    if (from && value >= from) {
      Object.assign(session, { range: { from, to: value }, designPage: 0, datePage: 0 });
      await draw(bot, chatId, userId, session.gridOf || 'pick_design');
      return;
    }
    if (!from) from = value;
  }
  // The screen it was opened from is the one it returns to.
  if (session.step !== 'pick_dates') session.gridOf = ['design_dates', 'design_day'].includes(session.step) ? 'design_dates' : 'pick_design';
  session.step = 'pick_dates';
  takeTurn(userId, session);
  sessionStore.set(userId, session);
  const screen = gridScreen(session, verb === 'dm' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : null, from);
  await render(bot, chatId, userId, screen.text, screen.rows);
}

async function handleCallback(bot, query) {
  const data = query.data || '';
  if (!data.startsWith('sdd:')) return false;
  const userId = String(query.from.id);
  const chatId = query.message.chat.id;
  try { await bot.answerCallbackQuery(query.id); } catch (_) { /* stale tap */ }
  const go = (step) => draw(bot, chatId, userId, step);
  const closeCard = async () => {
    try {
      await bot.editMessageText('📦 Closed.', {
        chat_id: chatId, message_id: query.message.message_id,
        reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] },
      });
    } catch (_) { /* the card is gone */ }
  };
  if ((sessionStore.get(userId) || {}).type !== SESSION_TYPE) {
    // A card with nothing behind it any more. Close closes it and an empty
    // calendar cell does nothing: neither touches what is open now. Any
    // other button makes it the warehouse list, and says why.
    if (data === 'sdd:close') { await closeCard(); return true; }
    if (data.endsWith(':noop')) return true;
    sessionStore.set(userId, { ...newSession(query.message.message_id), reopened: true });
    await go('pick_warehouse');
    return true;
  }
  // TRF-9b — any navigation tap takes down a document another screen left open.
  try { await require('../services/ephemeralDocs').sweep(bot, userId); } catch (_) { /* viewer state only */ }
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) return true; // closed in the meantime

  if (data === 'sdd:close') {
    sessionStore.clear(userId, 'completed');
    await closeCard();
    return true;
  }

  const [, verb, arg = ''] = data.split(':');
  const n = Number(arg);
  const here = SCREENS[session.step] ? session.step : (session.gridOf || 'pick_design');
  switch (verb) {
    case 'w': {
      const warehouse = (session._whs || [])[n];
      if (warehouse !== undefined) Object.assign(session, { warehouse, design: undefined, dday: undefined, designPage: 0, datePage: 0 });
      await go(warehouse === undefined ? 'pick_warehouse' : 'pick_design');
      return true;
    }
    case 'g': {
      const design = (session._designs || [])[n];
      if (design) Object.assign(session, { design, dday: undefined, datePage: 0 });
      await go(design ? 'design_dates' : 'pick_design');
      return true;
    }
    case 'e': {
      const day = (session._ddays || [])[n];
      if (day !== undefined) Object.assign(session, { dday: day, cardPage: 0 });
      await go(day === undefined ? 'design_dates' : 'design_day');
      return true;
    }
    case 'gp': session.designPage = n; await go('pick_design'); return true;
    case 'ep': session.datePage = n; await go('design_dates'); return true;
    case 'cp': session.cardPage = n; await go('design_day'); return true;
    case 'u': session.unit = arg === 'b' ? 'b' : 't'; await go(here); return true;
    case 'ka': Object.assign(session, { range: null, designPage: 0, datePage: 0 }); await go(here); return true;
    case 'kx': await go(session.gridOf); return true;
    case 'to': await go(arg); return true;
    case 'ks':
    case 'ke':
      if (data.endsWith(':noop')) return true;
      if (session.warehouse) await onGrid(bot, chatId, userId, session, data); else await go('pick_warehouse');
      return true;
    default: await go(here); return true; // 🔄 Try again, and buttons of retired cards
  }
}

module.exports = { start, handleCallback, SESSION_TYPE, _internals: { chipPage, controlRows, dayText, isDay } };
