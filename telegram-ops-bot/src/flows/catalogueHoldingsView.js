'use strict';

/**
 * CAT-H1 (04-Dec-2026) — sample catalogues BY DESIGN, inside 📊 Catalog
 * Tracker (specs/CAT-H1_CATALOGUES_BY_DESIGN.md).
 *
 * Owner, 04-Dec-2026, with the Supply Request design screen and the Stock
 * by shade card as the two pictures to follow: "I want to see the sample
 * catalogue same like the picture above to know the quantity of each
 * catalogue remaining with us. Once I select the design it show 2 option.
 * 1. With us → Office/store/warehouse (details). 2. With customer
 * (registered) … just design with customer and the quantity with size
 * they hold."
 *
 *   list     one chip per design, `90252 (6 / 9)` = with us / total,
 *            eight a page with the supply request's own Prev / More row
 *   design   the two options (a third, With marketers, only when a
 *            marketer holds a copy — otherwise the numbers would not add up)
 *   with us  one block per office / store / warehouse, with its sizes
 *            (CAT-L1: one line per load where a place holds a named load)
 *   with …   one block per customer: since when, how many, which sizes
 *
 * Read-only. Callbacks ride the tracker's own namespace (`ctr:dv:*`), so
 * the controller routes them already:
 *   ctr:dv:l:<page>            the list
 *   ctr:dv:ls                  the list, at the page the person left
 *   ctr:dv:d:<design>          one design
 *   ctr:dv:u:<design>          with us
 *   ctr:dv:c:<page>:<design>   with customers
 *   ctr:dv:m:<page>:<design>   with marketers
 * The design is the LAST field, so a colon inside a design code cannot
 * break the parse.
 */

const catalogStockRepo = require('../repositories/catalogStockRepository');
const catalogLedgerRepo = require('../repositories/catalogLedgerRepository');
const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const holdings = require('../services/catalogueHoldings');
const fmtDate = require('../utils/formatDate');
const { editOrSend, cbSafe } = require('../utils/telegramUI');
const { mdEscape } = require('../utils/flowKit');
const logger = require('../utils/logger');

/** The supply request's design page — the screen the owner pointed at. */
const DESIGNS_PER_PAGE = 8;
const HOLDERS_PER_PAGE = 12;

const MENU_ROW = [{ text: '🏠 Back to menu', callback_data: 'act:__back__' }];

function sizeIcon(size) { return String(size).trim().toLowerCase() === 'big' ? '📘' : '📗'; }
function sizesLine(sizes) {
  return sizes.map((s) => `${sizeIcon(s.size)} ${mdEscape(s.size)} ×${s.qty}`).join(' · ');
}
/** CAT-L1 — does any of these name a load (a non-empty Load cell)? */
const namesALoad = (list) => (list || []).some((x) => String((x && x.load) || '').trim());
/**
 * CAT-L1 — what a person holds by size and load:
 * `📘 Big ×2 (05-Dec-2026) · 📗 Small ×1`. A copy of earlier stock carries
 * no load in brackets.
 */
function partsLine(parts, labelOf) {
  return parts.map((p) => `${sizeIcon(p.size)} ${mdEscape(p.size)} ×${p.qty}${String(p.load || '').trim() ? ` (${mdEscape(labelOf(p.load))})` : ''}`).join(' · ');
}
function clampPage(page, count, per) {
  const pages = Math.max(1, Math.ceil(count / per));
  const p = Math.min(Math.max(0, parseInt(page, 10) || 0), pages - 1);
  return { page: p, pages, start: p * per };
}
/** The supply request's own nav row: `⬅️ Prev` · `More (N) ➡️`. */
function navRow(pg, count, per, cbFor) {
  const nav = [];
  if (pg.page > 0) nav.push({ text: '⬅️ Prev', callback_data: cbFor(pg.page - 1) });
  const left = count - pg.start - per;
  if (left > 0) nav.push({ text: `More (${left}) ➡️`, callback_data: cbFor(pg.page + 1) });
  return nav;
}
function draw(bot, chatId, session, text, rows) {
  return editOrSend(bot, chatId, session.flowMessageId, text,
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
}

/**
 * The stock sheet's rows, or null when it could not be read. The repository's
 * plain `getAll` turns a failed read into an empty list; this screen would
 * then say "no catalogue stock is recorded" about a sheet it failed to read.
 */
async function readStock() {
  try {
    return await catalogStockRepo.getAllStrict();
  } catch (e) {
    logger.warn(`catalogueHoldingsView: the catalogue stock sheet could not be read: ${e.message}`);
    return null;
  }
}

/** Nothing is shown rather than a wrong count; `retry` is the tap that led here. */
function unreadable(bot, chatId, session, retry) {
  return draw(bot, chatId, session,
    '📚 *Sample catalogues*\n\n⚠️ The catalogue stock sheet could not be read just now, so nothing is shown. Tap 🔄 Try again in a minute.',
    [[{ text: '🔄 Try again', callback_data: cbSafe(retry) }],
      [{ text: '📊 More views', callback_data: 'ctr:back' }, MENU_ROW[0]]]);
}

/* ── the list ──────────────────────────────────────────────────────── */

async function showList(bot, chatId, session, page) {
  const stock = await readStock();
  if (!stock) return unreadable(bot, chatId, session, `ctr:dv:l:${parseInt(page, 10) || 0}`);
  const list = holdings.designs(stock);
  if (!list.length) {
    return draw(bot, chatId, session,
      '📚 *Sample catalogues*\n\n_No catalogue stock is recorded yet. Add it in 🗂 Manage Catalog Stock._',
      [[{ text: '📊 More views', callback_data: 'ctr:back' }], MENU_ROW]);
  }
  const pg = clampPage(page, list.length, DESIGNS_PER_PAGE);
  session.dvPage = pg.page;
  const t = holdings.totals(list);
  const rows = list.slice(pg.start, pg.start + DESIGNS_PER_PAGE).map((d) => ([{
    text: `${d.design} (${d.withUs} / ${d.total})`,
    callback_data: cbSafe(`ctr:dv:d:${d.design}`),
  }]));
  const nav = navRow(pg, list.length, DESIGNS_PER_PAGE, (n) => `ctr:dv:l:${n}`);
  if (nav.length) rows.push(nav);
  // The tracker's other views (by customer, by marketer, profiles, recent).
  rows.push([{ text: '📊 More views', callback_data: 'ctr:back' }, MENU_ROW[0]]);
  const pageNote = list.length > DESIGNS_PER_PAGE
    ? ` (${pg.start + 1}–${Math.min(pg.start + DESIGNS_PER_PAGE, list.length)} of ${list.length})` : '';
  return draw(bot, chatId, session,
    '📚 *Sample catalogues* · 🏬 All places\n'
    + `📊 ${t.withUs} / ${t.total} _(with us / total)_\n\nSelect design${pageNote}:`,
    rows);
}

/* ── one design ────────────────────────────────────────────────────── */

/**
 * Everything the three detail cards need, read once per tap.
 *
 * The names come from two records together: the ledger says which catalogues
 * came back, the approved requests name the ones the ledger cannot. An
 * unread ledger must therefore name NOBODY (`ledgerUnread`): read as empty
 * it would make every catalogue ever supplied look still out, the returned
 * ones included (review, 04-Dec).
 * @returns {Promise<object>} `{ unreadable: true }` when the stock sheet could not be read
 */
async function load(design) {
  const stock = await readStock();
  if (!stock) return { unreadable: true };
  const entry = holdings.findDesign(holdings.designs(stock), design);
  const name = entry ? entry.design : String(design);
  let ledger = null;
  try {
    ledger = await catalogLedgerRepo.getAllStrict();
  } catch (e) {
    logger.warn(`catalogueHoldingsView: the catalogue ledger could not be read: ${e.message}`);
  }
  let decided = [];
  let queueUnread = false;
  if (ledger) {
    try {
      decided = await approvalQueueRepository.getResolved();
    } catch (e) {
      queueUnread = true;
      logger.warn(`catalogueHoldingsView: the approvals sheet could not be read: ${e.message}`);
    }
  }
  const out = ledger ? holdings.outstanding(ledger, decided) : [];
  return {
    stock, entry, name, queueUnread, ledgerUnread: !ledger,
    customers: holdings.holders(out, name, 'customer', { loads: true }),
    marketers: holdings.holders(out, name, 'marketer', { loads: true }),
  };
}

function gone(bot, chatId, session, design) {
  return draw(bot, chatId, session,
    `📚 *${mdEscape(design)}*\n\n_No catalogue stock is recorded for this design any more._`,
    [[{ text: '⬅️ Designs', callback_data: 'ctr:dv:ls' }], MENU_ROW]);
}

function backRows(name) {
  return [
    [{ text: `⬅️ ${name}`, callback_data: cbSafe(`ctr:dv:d:${name}`) }, { text: '⬅️ Designs', callback_data: 'ctr:dv:ls' }],
    MENU_ROW,
  ];
}

async function showDesign(bot, chatId, session, design) {
  const v = await load(design);
  if (v.unreadable) return unreadable(bot, chatId, session, `ctr:dv:d:${design}`);
  if (!v.entry) return gone(bot, chatId, session, design);
  const d = v.entry;
  // The figures on this card are the stock sheet's own counts, the same as
  // on the list. The cards behind the buttons name the people; when the
  // two records disagree, those cards say so.
  const showMarketers = d.withMarketers !== 0 || v.marketers.length > 0;
  const lines = [
    `📚 *${mdEscape(d.design)}* — sample catalogue`,
    `📊 ${d.withUs} / ${d.total} _(with us / total)_`,
  ];
  const rows = [
    [{ text: `🏬 With us (${d.withUs})`, callback_data: cbSafe(`ctr:dv:u:${d.design}`) }],
    [{ text: `👤 With customers (${d.withCustomers})`, callback_data: cbSafe(`ctr:dv:c:0:${d.design}`) }],
  ];
  if (showMarketers) {
    rows.push([{ text: `🧑‍💼 With marketers (${d.withMarketers})`, callback_data: cbSafe(`ctr:dv:m:0:${d.design}`) }]);
  }
  rows.push([{ text: '⬅️ Designs', callback_data: 'ctr:dv:ls' }, MENU_ROW[0]]);
  return draw(bot, chatId, session, lines.join('\n'), rows);
}

async function showWithUs(bot, chatId, session, design) {
  const v = await load(design);
  if (v.unreadable) return unreadable(bot, chatId, session, `ctr:dv:u:${design}`);
  if (!v.entry) return gone(bot, chatId, session, design);
  const places = holdings.withUs(v.stock, v.name, { loads: true });
  // CAT-L1 — a place that holds a named load lists one line per load
  // (newest first, earlier stock last); a place with earlier stock alone
  // reads as it always did.
  const labelOf = holdings.loadLabels(places.flatMap((p) => p.loads.map((l) => l.load)));
  let text = `📚 *${mdEscape(v.name)}* — with us\n`;
  if (!places.length) {
    text += '\n_None with us: every copy is out._';
  } else {
    text += `🏬 *${v.entry.withUs}* ${v.entry.withUs === 1 ? 'catalogue' : 'catalogues'} · ${places.length} ${places.length === 1 ? 'place' : 'places'}\n`;
    for (const p of places) {
      const body = namesALoad(p.loads)
        ? p.loads.map((l) => `${mdEscape(labelOf(l.load))} — ${sizesLine(l.sizes)}`).join('\n')
        : sizesLine(p.sizes);
      text += `\n🏬 ${mdEscape(p.place)} — *${p.total}*\n${body}\n`;
    }
  }
  return draw(bot, chatId, session, text.trimEnd(), backRows(v.name));
}

/**
 * The people who hold a design: `15-Jul-26 — Alabi Johnson (2)` and, under
 * it, what they hold by size — the Stock by shade card's own grammar.
 */
async function showHolders(bot, chatId, session, design, type, page) {
  const v = await load(design);
  const isMkt = type === 'marketer';
  const again = `ctr:dv:${isMkt ? 'm' : 'c'}:${parseInt(page, 10) || 0}:${design}`;
  if (v.unreadable) return unreadable(bot, chatId, session, again);
  if (!v.entry) return gone(bot, chatId, session, design);
  const list = isMkt ? v.marketers : v.customers;
  const named = holdings.heldTotal(list);
  const counted = isMkt ? v.entry.withMarketers : v.entry.withCustomers;
  const who = isMkt ? 'marketers' : 'customers';
  const icon = isMkt ? '🧑‍💼' : '👤';
  let text = `📚 *${mdEscape(v.name)}* — with ${who}\n`;
  const rows = [];
  if (v.ledgerUnread) {
    // No names at all rather than wrong ones; the count is the stock sheet's.
    text += `\n⚠️ The catalogue ledger could not be read just now, so nobody is named here.\nThe stock sheet counts *${counted}* with ${who}. Tap 🔄 Try again in a minute.`;
    rows.push([{ text: '🔄 Try again', callback_data: cbSafe(again) }]);
    rows.push(...backRows(v.name));
    return draw(bot, chatId, session, text, rows);
  }
  if (!list.length) {
    text += `\n_No ${isMkt ? 'marketer' : 'customer'} is named as holding this catalogue._\n`;
  } else {
    const pg = clampPage(page, list.length, HOLDERS_PER_PAGE);
    const people = list.length === 1 ? (isMkt ? 'marketer' : 'customer') : who;
    text += `${icon} *${named}* ${named === 1 ? 'catalogue' : 'catalogues'} · ${list.length} ${people}`;
    if (list.length > HOLDERS_PER_PAGE) {
      text += ` (${pg.start + 1}–${Math.min(pg.start + HOLDERS_PER_PAGE, list.length)} of ${list.length})`;
    }
    text += '\n';
    const shown = list.slice(pg.start, pg.start + HOLDERS_PER_PAGE);
    // CAT-L1 — a holding names its load when the hand-out has one.
    const labelOf = holdings.loadLabels(shown.flatMap((h) => (h.parts || []).map((x) => x.load)));
    for (const h of shown) {
      const day = h.since ? fmtDate.short(h.since) : '—';
      const what = namesALoad(h.parts) ? partsLine(h.parts, labelOf) : sizesLine(h.sizes);
      text += `\n${day} — ${mdEscape(h.name)} (${h.total})\n${what}\n`;
    }
    const nav = navRow(pg, list.length, HOLDERS_PER_PAGE, (n) => cbSafe(`ctr:dv:${isMkt ? 'm' : 'c'}:${n}:${v.name}`));
    if (nav.length) rows.push(nav);
  }
  // Two records, one screen: when they disagree the card says so rather
  // than picking one in silence.
  if (named !== counted) {
    text += `\nℹ️ The stock sheet counts *${counted}* with ${who}; *${named}* ${named === 1 ? 'is' : 'are'} named here.\n`;
  }
  if (v.queueUnread) text += '\n⚠️ The approvals sheet could not be read just now: a name may be missing. Tap again in a minute.\n';
  rows.push(...backRows(v.name));
  return draw(bot, chatId, session, text.trimEnd(), rows);
}

/* ── dispatch ──────────────────────────────────────────────────────── */

/**
 * Handle one `ctr:dv:*` tap. The tracker has already answered the callback
 * and holds the session; this draws into the tracker's own card.
 * @returns {Promise<object|undefined>} the message drawn (the tracker anchors on it)
 */
async function handle(bot, chatId, session, data) {
  const rest = String(data || '').slice('ctr:dv:'.length);
  if (rest === 'ls') return showList(bot, chatId, session, session.dvPage || 0);
  if (rest.startsWith('l:')) return showList(bot, chatId, session, rest.slice(2));
  if (rest.startsWith('d:')) return showDesign(bot, chatId, session, rest.slice(2));
  if (rest.startsWith('u:')) return showWithUs(bot, chatId, session, rest.slice(2));
  if (rest.startsWith('c:') || rest.startsWith('m:')) {
    const cut = rest.indexOf(':', 2);
    if (cut === -1) return showList(bot, chatId, session, session.dvPage || 0);
    return showHolders(bot, chatId, session, rest.slice(cut + 1),
      rest[0] === 'm' ? 'marketer' : 'customer', rest.slice(2, cut));
  }
  return showList(bot, chatId, session, session.dvPage || 0);
}

module.exports = { handle, showList, DESIGNS_PER_PAGE, HOLDERS_PER_PAGE };
