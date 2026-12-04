'use strict';

/**
 * CAT-E1 (04-Dec-2026) — catalogue entry: an employee enters what is held,
 * one admin approves.
 *
 * Owner, 04-Dec-2026: "There will be entries made for this through one admin
 * approval, entered by one of the employees in the company as a sheet or in
 * the typing." Then, on the layout and five choices: "Go with your
 * recommendations".
 *
 * This file is the PURE half: no sheet, no Telegram.
 *   - `rowsFromText` / `rowsFromSheet`  what a person typed or sent → rows of cells
 *   - `read`        rows → an entry: counts, customer lines, and what was not read (and why)
 *   - `checkCard` / `approvalSummary`    what the person and the admin are shown
 *   - `fits`        an entry must fit ONE approval card: the admin sees every line he approves
 *   - `decide`      at the approval: what each line does, on a fresh read
 *   - `settle`      the decision → the rows to add and the numbers to write, all in ONE write
 *
 * The owner's rules (specs/CAT-E1_CATALOGUE_ENTRY.md, BUSINESS_RULES §23):
 *   D1  a line with no customer is a COUNT — it replaces the number recorded
 *       with us for that design + size + place;
 *   D4  a customer who is not on the customer list is not read.
 * Nothing is guessed: a line that breaks a rule is not read, and says why.
 */

const crypto = require('crypto');
const fmtDate = require('../utils/formatDate');
const { mdEscape } = require('../utils/flowKit');
const { fitLines, joinWithin } = require('../utils/textBudget');

/** Lines one entry may carry (the request rides in one ApprovalQueue cell). */
const MAX_LINES = 150;
/** No store holds more copies of one catalogue than this; a larger number is a typing slip. */
const MAX_QTY = 9999;
/**
 * The room an entry's lines have on ONE approval card. A Telegram message
 * holds 4,096 characters; the card around the lines (who asked, the
 * reference, a duplicate note) takes the rest. An entry that does not fit is
 * not sent: an admin must be able to read every line he approves.
 */
const CARD_ROOM = 3300;
/** A cell longer than this is not a design, a place or a name. */
const CELL_MAX = 120;

const SIZES = { big: 'Big', small: 'Small' };
const FIELDS = ['design', 'size', 'place', 'quantity', 'customer', 'since'];
const REQUIRED = ['design', 'size', 'place', 'quantity'];
/**
 * Column names a sheet's first row may use, per field. A short list on
 * purpose: `Number` or `No.` is usually a row's serial number and `Name`
 * could be anybody's, so neither is a column here. A first row that names a
 * column outside this list, or one field twice, stops the whole entry.
 */
const HEADER_NAMES = {
  design: ['design', 'design no', 'design no.', 'design number', 'design code'],
  size: ['size', 'catalog size', 'catalogue size'],
  place: ['place', 'warehouse', 'store', 'office', 'location'],
  quantity: ['quantity', 'qty', 'copies'],
  customer: ['customer', 'customer name', 'holder', 'with customer'],
  since: ['given on', 'given', 'date given', 'date', 'day', 'since'],
};
const FIELD_WORDS = { design: 'Design', size: 'Size', place: 'Place', quantity: 'Quantity', customer: 'Customer', since: 'Given on' };
/**
 * Customer statuses that are not on the customer list as every picker shows
 * it (customerEntity.HIDDEN_STATUSES): removed, merged away, never approved.
 */
const HUSK_STATUSES = new Set(['merged', 'rejected', 'inactive', 'pending']);
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** A month by its full name or its first three letters (`Sept` too); -1 for any other word. */
function monthOf(word) {
  const w = String(word || '').toLowerCase();
  if (w === 'sept') return 8;
  return MONTH_NAMES.findIndex((m) => m === w || m.slice(0, 3) === w);
}

/**
 * One cell's text. Characters that cannot be seen (a zero-width space, a
 * direction mark, a byte-order mark: text pasted from a chat often carries
 * them) are dropped, so `77019` with one hidden behind it is still 77019.
 */
const text = (v) => String(v == null ? '' : v).replace(/\p{Cf}/gu, '').trim();
const norm = (v) => text(v).toLowerCase().replace(/\s+/g, ' ');
/** What a person sent, quoted back at them: one line, never longer than a card can carry. */
const quoted = (v) => {
  const t = text(v).replace(/\s+/g, ' ');
  return `"${t.length > 40 ? `${t.slice(0, 39)}…` : t}"`;
};
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sizeIcon = (size) => (norm(size) === 'big' ? '📘' : '📗');
const keyOf = (design, size, place) => `${norm(design)}|${norm(size)}|${norm(place)}`;

/* ── a day, as a person writes it ──────────────────────────────────────── */

function iso(y, m, d) {
  if (y < 2000 || y > 2100) return ''; // not a year a catalogue was given in
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const fullYear = (y) => (y < 100 ? 2000 + y : y);

/**
 * A day typed by a person or held by a sheet cell → `YYYY-MM-DD`, or '' when
 * it is not a day. Day first, as written here: `15-Jul-2026`, `15 July 2026`,
 * `15/07/2026`, `15-07-26`, `2026-07-15`; a sheet's date cell (a Date, or the
 * spreadsheet's day number). Never a guess: `31-Feb-2026` is not a day, nor
 * is `15-Junk-2026`, nor a year before 2000.
 * @param {*} value
 * @returns {string}
 */
function dayFrom(value) {
  if (value == null || value === '') return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : fmtDate.lagosDay(value);
  if (typeof value === 'number') {
    // A spreadsheet's day number (days since 30-Dec-1899); 2000 … 2100 only.
    if (!Number.isFinite(value) || value < 36526 || value > 73415) return '';
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
    return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const s = text(value);
  // 2026-07-15, alone or followed by a time of day.
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  // 15-Jul-2026, 15 July 2026, 15 Jul 26.
  m = s.match(/^(\d{1,2})[-/. ]+([A-Za-z]{3,9})\.?[-/., ]+(\d{2}|\d{4})$/);
  if (m) {
    const mon = monthOf(m[2]);
    return mon < 0 ? '' : iso(fullYear(+m[3]), mon + 1, +m[1]);
  }
  // 15/07/2026, day first.
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) return iso(fullYear(+m[3]), +m[2], +m[1]);
  return '';
}

/* ── what was sent → rows of cells ─────────────────────────────────────── */

/** One cell as text: a sheet's number 77019 is the code `77019`, never `77019.0`. */
function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : fmtDate.lagosDay(v);
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return text(v).slice(0, CELL_MAX);
}

function headerField(cell) {
  const c = norm(cell);
  if (!c) return '';
  return FIELDS.find((f) => HEADER_NAMES[f].includes(c)) || '';
}

/**
 * Lay raw rows of cells onto the six fields. A first row that names its
 * columns is used as the map and passed over; without one the cells are taken
 * by position: design, size, place, quantity, customer, day.
 * @param {Array<{n: number, cells: Array<*>}>} raw  `n` = the line / sheet row number the person sees
 * @param {'Line'|'Row'} unit
 * @returns {{rows: Array<object>, unit: string, fatal: string}}
 */
function layOut(raw, unit) {
  const filled = (raw || []).filter((r) => r && (r.cells || []).some((c) => cellText(c) !== ''));
  if (!filled.length) return { rows: [], unit, fatal: '' };
  const stop = (fatal) => ({ rows: [], unit, fatal });
  const u = unit.toLowerCase();
  let map = FIELDS.map((f, i) => [f, i]);
  let body = filled;
  const head = filled[0].cells;
  const first = head.map(headerField);
  if (first[0] === 'design' || first.filter(Boolean).length >= 2) {
    // The first row names the columns. Every name must be one the bot reads,
    // and each field is named once: a column it would have to ignore, or
    // choose between, is exactly where a wrong number comes from.
    const unknown = head.map(cellText).filter((c, i) => c !== '' && !first[i]);
    if (unknown.length) {
      return stop(`The first ${u} names a column the bot does not read: ${unknown.slice(0, 3).map(quoted).join(', ')}. The columns are ${FIELDS.map((f) => FIELD_WORDS[f]).join(', ')}.`);
    }
    const twice = FIELDS.find((f) => first.filter((x) => x === f).length > 1);
    if (twice) {
      const names = head.map(cellText).filter((c, i) => first[i] === twice);
      return stop(`The first ${u} names the ${FIELD_WORDS[twice].toLowerCase()} column twice (${names.slice(0, 3).map(quoted).join(' and ')}). Keep one.`);
    }
    const missing = REQUIRED.filter((f) => !first.includes(f));
    if (missing.length) {
      return stop(`The first ${u} names the columns, but there is no column called ${missing.map((f) => FIELD_WORDS[f]).join(', ')}.`);
    }
    map = FIELDS.filter((f) => first.includes(f)).map((f) => [f, first.indexOf(f)]);
    body = filled.slice(1);
  }
  const used = new Set(map.map(([, i]) => i));
  const rows = body.map((r) => {
    const row = { n: r.n };
    for (const [f, i] of map) row[f] = f === 'since' ? r.cells[i] : cellText(r.cells[i]);
    for (const f of FIELDS) if (!(f in row)) row[f] = '';
    // A cell that belongs to no column is never dropped in silence.
    row.extra = r.cells.map((c, i) => (used.has(i) ? '' : cellText(c))).filter((c) => c !== '');
    return row;
  });
  return { rows, unit, fatal: '' };
}

/**
 * Typed lines → rows. One line per entry; cells between commas, or between
 * tabs (rows copied out of a spreadsheet). Line numbers are the person's own.
 * @param {string} message
 */
function rowsFromText(message) {
  const raw = String(message == null ? '' : message).split(/\r?\n/).map((line, i) => ({
    n: i + 1,
    cells: (line.includes('\t') ? line.split('\t') : splitCommas(line)).map((c) => c.trim()),
  }));
  return layOut(raw, 'Line');
}

/** Cells between commas; a cell written "inside quotes" keeps its commas (`"Bello, Sons"`). */
function splitCommas(line) {
  if (!line.includes('"')) return line.split(',');
  const cells = [];
  let cell = '';
  let inside = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inside && line[i + 1] === '"') { cell += '"'; i += 1; } else inside = !inside;
    } else if (ch === ',' && !inside) { cells.push(cell); cell = ''; } else cell += ch;
  }
  cells.push(cell);
  return cells;
}

/**
 * A sheet read as an array of arrays → rows. Row numbers are the sheet's own:
 * `firstRow` is the sheet row the first array came from (a sheet whose used
 * cells start at row 3 hands its first array over as row 3), and blank rows
 * in between must still be in `aoa`, so every row keeps its number.
 * @param {Array<Array<*>>} aoa
 * @param {{firstRow?: number}} [opts]
 */
function rowsFromSheet(aoa, opts = {}) {
  const first = Number.isInteger(opts.firstRow) && opts.firstRow > 0 ? opts.firstRow : 1;
  const raw = (aoa || []).map((cells, i) => ({ n: first + i, cells: Array.isArray(cells) ? cells : [] }));
  return layOut(raw, 'Row');
}

/* ── the rules ─────────────────────────────────────────────────────────── */

/** `list` matched by exact name (letter case and spaces ignored); the sheet's own spelling comes back. */
function canonical(list, value) {
  const want = norm(value);
  return (list || []).find((x) => norm(x) === want) || '';
}

/** A place: its full name, or a beginning that fits ONE place only. */
function placeOf(places, value) {
  const exact = canonical(places, value);
  if (exact) return exact;
  const want = norm(value);
  if (want.length < 3) return '';
  const hits = (places || []).filter((p) => norm(p).startsWith(want));
  return hits.length === 1 ? hits[0] : '';
}

/**
 * A customer on the customer list, by name and then by any other registered
 * spelling — the same reading as customersRepository.findByName. Two live
 * customers under one name is nobody: the line must not pick one.
 * @returns {{customer: object|null, why: string}}
 */
function customerOf(customers, value) {
  const want = norm(value);
  const live = (customers || []).filter((c) => c && !HUSK_STATUSES.has(norm(c.status)));
  const byName = live.filter((c) => norm(c.name) === want);
  const byAlias = live.filter((c) => norm(c.name) !== want && (c.aliases || []).some((a) => norm(a) === want));
  if (byName.length > 1) return { customer: null, why: `${byName.length} customers are called ${quoted(value)}` };
  // A customer's own name wins over another customer's other spelling: the
  // house rule (customersRepository.findByName, CUS-2). Writing the name in
  // full is the one way to say which of the two is meant.
  if (byName.length === 1) return { customer: byName[0], why: '' };
  if (byAlias.length === 1) return { customer: byAlias[0], why: '' };
  if (byAlias.length > 1) return { customer: null, why: `${quoted(value)} is another spelling of ${byAlias.length} customers` };
  return { customer: null, why: `customer ${quoted(value)} is not on the customer list. Add them through ➕ Add Contact first` };
}

/** Every spelling one customer goes by, normalised. */
function spellings(customer) {
  return new Set([customer.name, ...(customer.aliases || [])].map(norm).filter(Boolean));
}

/** What `customer` already holds of design + size on record: `{qty, since}` or null. */
function heldBy(held, customer, design, size) {
  const names = spellings(customer);
  let qty = 0;
  let since = '';
  for (const r of held || []) {
    if (!r || r.recipientType !== 'customer') continue;
    if (!names.has(norm(r.recipientName)) || norm(r.design) !== norm(design) || norm(r.size) !== norm(size)) continue;
    qty += num(r.qty);
    if (r.since && (!since || r.since < since)) since = r.since;
  }
  return qty > 0 ? { qty, since } : null;
}

/** The number recorded with us for design + size + place (0 when there is no row). */
function recordedWithUs(stock, design, size, place) {
  const row = stockRow(stock, design, size, place);
  return row ? num(row.in_office_qty) : 0;
}

/** The CatalogStock row of design + size + place — the first one, as the repository's own `find`. */
function stockRow(stock, design, size, place) {
  const want = keyOf(design, size, place);
  return (stock || []).find((r) => r && keyOf(r.design, r.catalog_size, r.warehouse) === want) || null;
}

/**
 * How many rows the catalogue stock sheet holds for one design + size +
 * place. More than one (a row typed in by hand, twice) means "the recorded
 * number" is not one number: a count cannot replace it.
 */
function rowsOfKey(stock, design, size, place) {
  const want = keyOf(design, size, place);
  return (stock || []).filter((r) => r && keyOf(r.design, r.catalog_size, r.warehouse) === want).length;
}

/**
 * Rows → an entry.
 *
 * @param {{rows: Array<object>, unit: string, fatal: string}} laid  from rowsFromText / rowsFromSheet
 * @param {object} ctx
 * @param {string[]} ctx.designs    every design code the stock sheet or the catalogue stock knows
 * @param {string[]} ctx.places     every office / store / warehouse the bot knows
 * @param {Array<object>} ctx.customers  customersRepository rows
 * @param {Array<object>} ctx.stock      catalogStockRepository rows
 * @param {Array<object>} ctx.held       catalogueHoldings.outstanding(...) records
 * @param {string} ctx.today        the Lagos day, YYYY-MM-DD
 * @returns {{unit: string, fatal: string, counts: Array<object>, holdings: Array<object>, notRead: Array<{line: number, why: string}>}}
 */
function read(laid, ctx) {
  const unit = (laid && laid.unit) || 'Line';
  const out = { unit, fatal: (laid && laid.fatal) || '', counts: [], holdings: [], notRead: [], places: [...((ctx && ctx.places) || [])] };
  const rows = (laid && laid.rows) || [];
  if (out.fatal) return out;
  if (rows.length > MAX_LINES) {
    out.fatal = `This entry has ${rows.length} lines. One entry takes up to ${MAX_LINES}: send it in parts.`;
    out.tooMany = true;
    return out;
  }
  const seenCount = new Map();
  const seenHolding = new Map();
  const no = (line, why, kind) => out.notRead.push({ line, why, ...(kind ? { kind } : {}) });

  for (const r of rows) {
    const line = r.n;
    const missing = REQUIRED.filter((f) => text(r[f]) === '');
    if (missing.length) { no(line, `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`); continue; }
    if ((r.extra || []).length) {
      no(line, `there are more cells than columns (${quoted(r.extra[0])}). A name with a comma in it goes inside "quotes"`);
      continue;
    }

    const design = canonical(ctx.designs, r.design);
    if (!design) { no(line, `design ${quoted(r.design)} is not in the stock sheet`); continue; }
    const size = SIZES[norm(r.size)];
    if (!size) { no(line, `the size is Big or Small, not ${quoted(r.size)}`); continue; }
    const place = placeOf(ctx.places, r.place);
    if (!place) { no(line, `place ${quoted(r.place)} is not known`, 'place'); continue; }
    const q = text(r.quantity);
    if (!/^\d{1,6}$/.test(q)) { no(line, `the quantity is a whole number, not ${quoted(r.quantity)}`); continue; }
    const qty = parseInt(q, 10);
    if (qty > MAX_QTY) { no(line, `the quantity ${qty} is too large`); continue; }

    const dayGiven = r.since instanceof Date || typeof r.since === 'number' || text(r.since) !== '';
    if (text(r.customer) === '') {
      // A day with nobody named is a customer line that lost its customer
      // (one comma too many, an empty cell in the sheet): never a count.
      if (dayGiven) { no(line, `a day is given (${quoted(cellText(r.since))}) but no customer. A count has neither; a customer line has the name before the day`); continue; }
      const key = keyOf(design, size, place);
      if (seenCount.has(key)) { no(line, `the same design, size and place as ${unit.toLowerCase()} ${seenCount.get(key)}`); continue; }
      const twice = rowsOfKey(ctx.stock, design, size, place);
      if (twice > 1) { no(line, `the catalogue stock sheet holds ${twice} rows for ${design} ${size} at ${place}. An admin must make them one row before it can be counted`); continue; }
      seenCount.set(key, line);
      out.counts.push({ line, design, size, place, qty, was: recordedWithUs(ctx.stock, design, size, place) });
      continue;
    }

    const who = customerOf(ctx.customers, r.customer);
    if (!who.customer) { no(line, who.why); continue; }
    if (qty < 1) { no(line, 'a customer line needs a quantity of 1 or more'); continue; }
    let since = '';
    if (dayGiven) {
      since = dayFrom(r.since);
      if (!since) { no(line, `the day ${quoted(cellText(r.since))} is not a date. Write it like 15-Jul-2026`); continue; }
      if (ctx.today && since > ctx.today) { no(line, `the day ${fmtDate.short(since)} is in the future`); continue; }
    }
    const customer = text(who.customer.name);
    const key = `${norm(customer)}|${norm(design)}|${norm(size)}`;
    if (seenHolding.has(key)) { no(line, `the same customer, design and size as ${unit.toLowerCase()} ${seenHolding.get(key)}`); continue; }
    const has = heldBy(ctx.held, who.customer, design, size);
    if (has) {
      no(line, `${customer} already holds ${design} ${size} on record (${has.qty}${has.since ? `, since ${fmtDate.short(has.since)}` : ''})`);
      continue;
    }
    seenHolding.set(key, line);
    out.holdings.push({ line, design, size, place, qty, customer, since });
  }
  return out;
}

/** True when at least one line can be sent for approval. */
function hasLines(entry) {
  return !!entry && !entry.fatal && (entry.counts.length + entry.holdings.length) > 0;
}

/** May this entry be sent for approval? It has lines, and all of them fit one approval card. */
function sendable(entry) {
  return hasLines(entry) && fits(entry);
}

/* ── what people are shown ─────────────────────────────────────────────── */

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const sinceWord = (since) => (since ? `since ${fmtDate.short(since)}` : 'day not given');
const same = (v) => v;

/** `1. 77019 · 📘 Big · IDUMOTA · <tail>`; `esc` escapes the names for the screen it is drawn on. */
function countLine(c, tail, esc) {
  return `${c.line}. ${esc(c.design)} · ${sizeIcon(c.size)} ${c.size} · ${esc(c.place)} · ${tail}`;
}
/** `4. 77019 · 📘 Big ×2 · Bello Fabrics · since 15-Jul-26 · from IDUMOTA`. */
function holdingLine(h, esc) {
  return `${h.line}. ${esc(h.design)} · ${sizeIcon(h.size)} ${h.size} ×${h.qty} · ${esc(h.customer)} · ${sinceWord(h.since)} · from ${esc(h.place)}`;
}
/**
 * A block of lines within its room. What does not fit is named by its line
 * number on one closing line, never cut in the middle.
 */
function block(items, lineOf, budget) {
  return fitLines(items.map(lineOf), items.map((x) => String(x.line)), { budget, moreBudget: 150 });
}

/**
 * What the admins are shown: every line with the number it changes, as PLAIN
 * text (each screen escapes it for its own markup: the message admins are
 * sent, 🛂 Approvals, the hourly reminder).
 *
 * An entry is only ever sent when all of it fits ({@link fits}), so nothing
 * is left out here. The budgets below are a last guard for a request that
 * did not come through the door: the lines that fit, then the rest named by
 * number, never a card Telegram would refuse.
 *
 * @param {object} aj the request (or an entry: the same `counts` / `holdings`)
 * @param {{decided?: boolean}} [opts] `decided`: the record of a request already
 *   approved or rejected: what the approval left as it was is listed too
 * @returns {string}
 */
function approvalSummary(aj, opts = {}) {
  const counts = (aj && aj.counts) || [];
  const holdings = (aj && aj.holdings) || [];
  const parts = [`📥 Catalogue entry · ${plural(counts.length + holdings.length, 'line', 'lines')}`];
  const whole = fullLength(aj) <= CARD_ROOM;
  if (counts.length) parts.push('🏬 With us', ...block(counts, (c) => countLine(c, `${c.was} → ${c.qty}`, same), whole ? Infinity : (holdings.length ? 1900 : 3000)));
  if (holdings.length) parts.push('👤 With customers', ...block(holdings, (h) => holdingLine(h, same), whole ? Infinity : (counts.length ? 1100 : 3000)));
  if (aj && aj.source === 'sheet' && aj.fileName) parts.push(`Sent as a sheet: ${text(aj.fileName)}`);
  if (opts.decided && aj && aj.apply) {
    const left = leftLines(aj);
    if (left.length) {
      const heading = '⚠️ Left as they were:';
      // The record is ONE message. The entry's own lines come first; the
      // lines the approval left get the room that remains, and past it they
      // are named by number (the approval's reply said why for each).
      const used = parts.join('\n').length + heading.length + 2;
      const budget = Math.max(0, Math.min(900, RECORD_ROOM - used - 150));
      parts.push(heading, ...fitLines(left.map((l) => l.text), left.map((l) => l.code), { budget, moreBudget: 150 }));
    }
  }
  return parts.join('\n');
}

/** What the record of a decided entry may take of one message (the screen that draws it adds a line or two of its own). */
const RECORD_ROOM = 3700;

/** Every line of an entry, with nothing cut: the measure of whether it fits one card. */
function fullLength(entry) {
  const lines = [
    ...((entry && entry.counts) || []).map((c) => countLine(c, `${c.was} → ${c.qty}`, same)),
    ...((entry && entry.holdings) || []).map((h) => holdingLine(h, same)),
  ];
  return lines.reduce((n, l) => n + l.length + 1, 0) + 120;
}

/**
 * Does the whole entry fit ONE approval card? An admin approves what he can
 * read: an entry whose lines would be cut is not sent, it is sent in parts.
 * @param {object} entry from {@link read}
 * @returns {boolean}
 */
function fits(entry) {
  return fullLength(entry) <= CARD_ROOM;
}

/** About how many lines of THIS entry fit one card (a round number, for "send it in parts"). */
function partSize(entry) {
  const n = ((entry && entry.counts) || []).length + ((entry && entry.holdings) || []).length;
  if (!n) return 0;
  const per = Math.floor((n * CARD_ROOM) / fullLength(entry));
  return Math.max(10, Math.floor(per / 5) * 5);
}

/**
 * The check card: what was read, and what was not and why (Markdown).
 * @param {object} entry from {@link read}
 * @param {number} [maxLen] the room the card has (a notice above it and a
 *   line below it take some of one message's 4,096 characters)
 * @returns {string}
 */
function checkCard(entry, maxLen = CHECK_CARD_MAX) {
  if (entry.fatal) return `📥 *Catalogue entry*\n\n⚠️ ${mdEscape(entry.fatal)}\n\nNothing was read.`;
  // Every read line whole when the card has the room (the usual case); a
  // card that would pass what one message holds names its last lines by
  // number instead. Only the PERSON's card is ever shortened this way: an
  // entry whose lines do not fit the admin's card is not sent at all.
  const max = Math.max(900, Math.min(CHECK_CARD_MAX, Math.floor(maxLen) || CHECK_CARD_MAX));
  const whole = drawCheckCard(entry, { counts: Infinity, holdings: Infinity, notRead: 1500 });
  if (whole.length <= max) return whole;
  // The fixed lines of the card (its headings, three "…and N more" lines)
  // take about 750 characters; the rest is shared out between the blocks.
  const room = max - 750;
  const tight = drawCheckCard(entry, { counts: Math.floor(room * 0.5), holdings: Math.floor(room * 0.3), notRead: Math.floor(room * 0.2) });
  return tight.length <= max ? tight : drawCheckCard(entry, { counts: 0, holdings: 0, notRead: 0 });
}

/** What one message holds, less the room Markdown's own marks may take. */
const CHECK_CARD_MAX = 3900;

function drawCheckCard(entry, budget) {
  const unit = entry.unit || 'Line';
  const readCount = entry.counts.length + entry.holdings.length;
  const head = `📥 *Catalogue entry* · ${plural(readCount, `${unit.toLowerCase()} read`, `${unit.toLowerCase()}s read`)}`
    + (entry.notRead.length ? `, ${entry.notRead.length} not read` : '');
  const parts = [head];
  if (readCount > 0 && !fits(entry)) {
    parts.push(`⚠️ This is too long for one approval card: an admin must be able to read every line.\nSend it in parts of about ${partSize(entry)} lines.`);
  } else {
    if (entry.counts.length) {
      parts.push(['🏬 *With us*', ...block(entry.counts, (c) => countLine(c, `${c.qty} _(recorded ${c.was})_`, mdEscape), budget.counts)].join('\n'));
    }
    if (entry.holdings.length) {
      parts.push(['👤 *With customers*', ...block(entry.holdings, (h) => holdingLine(h, mdEscape), budget.holdings)].join('\n'));
    }
  }
  if (entry.notRead.length) {
    const lines = ['⚠️ *Not read*', ...block(entry.notRead, (x) => `${unit} ${x.line}: ${mdEscape(x.why)}`, budget.notRead)];
    if (entry.notRead.some((x) => x.kind === 'place') && (entry.places || []).length) {
      lines.push(`Places: ${joinWithin((entry.places || []).map(mdEscape), 300, ' · ')}`);
    }
    parts.push(lines.join('\n'));
  }
  if (!readCount) parts.push(entry.notRead.length ? '_Nothing could be read. Correct the lines and send them again._' : '_Nothing was found in what you sent._');
  return parts.join('\n\n');
}

/** `4 lines (3 with us · 1 with customers)`: the entry counted, for receipts and lists of requests. */
function detail(aj) {
  const c = ((aj && aj.counts) || []).length;
  const h = ((aj && aj.holdings) || []).length;
  const bits = [];
  if (c) bits.push(`${c} with us`);
  if (h) bits.push(`${h} with customers`);
  return `${plural(c + h, 'line', 'lines')}${bits.length ? ` (${bits.join(' · ')})` : ''}`;
}
/** `Catalogue entry · 4 lines (3 with us · 1 with customers)`. */
function oneLine(aj) {
  return `Catalogue entry · ${detail(aj)}`;
}

/** The same lines sent twice have the same fingerprint (order does not matter). */
function entryHash(entry) {
  const lines = [
    ...((entry && entry.counts) || []).map((c) => `c|${keyOf(c.design, c.size, c.place)}|${c.qty}`),
    ...((entry && entry.holdings) || []).map((h) => `h|${keyOf(h.design, h.size, h.place)}|${h.qty}|${norm(h.customer)}|${h.since || ''}`),
  ].sort();
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}

/**
 * The request an entry becomes.
 * @param {object} entry from {@link read}
 * @param {{userId: string, source: 'typed'|'sheet', fileName?: string, date: string}} meta
 */
function toActionJSON(entry, meta) {
  return {
    action: 'catalog_entry',
    source: meta.source,
    ...(meta.fileName ? { fileName: text(meta.fileName).slice(0, 80) } : {}),
    entryHash: entryHash(entry),
    counts: entry.counts.map((c) => ({ line: c.line, design: c.design, size: c.size, place: c.place, qty: c.qty, was: c.was })),
    holdings: entry.holdings.map((h) => ({ line: h.line, design: h.design, size: h.size, place: h.place, qty: h.qty, customer: h.customer, since: h.since || '' })),
    requestedBy: String(meta.userId),
    date: meta.date,
  };
}

/* ── the approval ──────────────────────────────────────────────────────── */

/**
 * The approval: what each line does, decided against the sheets as they are
 * at the tap (read afresh, under the catalogue lock).
 *
 *  - a count whose recorded number is still what the card showed → `set`;
 *    already equal to the count → `same`; anything else → `changed` (left
 *    alone: a supply or a return approved in between is never overwritten);
 *    a design + size + place the sheet now holds in two rows → `doubled`
 *    (left alone: there is no one number to replace);
 *  - a customer line → `add`, unless the holding is on record by now
 *    (`on_record`) or the customer is no longer on the list (`no_customer`).
 *
 * `rows` are the numbers to write, one per design + size + place, each with
 * the number it is (`from`) and the number it becomes (`to`).
 *
 * @param {object} aj the request
 * @param {{stock: Array<object>, held: Array<object>, customers: Array<object>}} now
 * @returns {{counts: Array<object>, holdings: Array<object>, rows: Array<object>}}
 */
function decide(aj, now) {
  const rows = new Map();
  const rowFor = (design, size, place) => {
    const key = keyOf(design, size, place);
    if (!rows.has(key)) rows.set(key, { design, size, place, inOffice: null, withCustomers: null });
    return rows.get(key);
  };
  const counts = ((aj && aj.counts) || []).map((c) => {
    const recorded = recordedWithUs(now.stock, c.design, c.size, c.place);
    let verdict = 'changed';
    if (rowsOfKey(now.stock, c.design, c.size, c.place) > 1) verdict = 'doubled';
    else if (recorded === c.qty) verdict = 'same';
    else if (recorded === c.was) verdict = 'set';
    if (verdict === 'set') rowFor(c.design, c.size, c.place).inOffice = { from: recorded, to: c.qty };
    return { line: c.line, verdict, now: recorded };
  });
  const holdings = ((aj && aj.holdings) || []).map((h) => {
    const who = customerOf(now.customers, h.customer);
    const has = who.customer ? heldBy(now.held, who.customer, h.design, h.size) : null;
    if (!who.customer) return { line: h.line, verdict: 'no_customer' };
    if (has) return { line: h.line, verdict: 'on_record' };
    const row = rowFor(h.design, h.size, h.place);
    const stock = stockRow(now.stock, h.design, h.size, h.place);
    const from = row.withCustomers ? row.withCustomers.from : (stock ? num(stock.with_customers_qty) : 0);
    const to = (row.withCustomers ? row.withCustomers.to : from) + h.qty;
    row.withCustomers = { from, to };
    // The customer as the list names them NOW (a customer renamed or merged
    // since the entry was made is written under the name they go by today).
    const name = text(who.customer.name);
    return { line: h.line, verdict: 'add', ...(name && name !== h.customer ? { as: name } : {}) };
  });
  return { counts, holdings, rows: [...rows.values()].filter((r) => r.inOffice || r.withCustomers) };
}

/**
 * A decision against the catalogue stock it was made on → what to write.
 *
 * A design + size + place with no row is added with its numbers (`missing`);
 * every other changed number is an update of its row (`updates`). The
 * approval sends both, the ledger rows and the request's own mark as ONE
 * write.
 *
 * Each number is written only where the sheet holds the number the decision
 * saw (`from`). Decided and settled on one read, that is always so; `moved`
 * names any row where it is not, and the approval then writes nothing at
 * all rather than a number worked out from another one.
 *
 * @param {{rows: Array<object>}} apply  from {@link decide}
 * @param {Array<object>} stock catalogStockRepository rows: the read the decision was made on
 * @returns {{missing: Array<object>, updates: Array<object>, moved: Array<object>}}
 *   `missing`: `{design, size, place, inOffice, withCustomers}`;
 *   `updates`: `{rowIndex, inOffice, withCustomers, withMarketers}`.
 */
function settle(apply, stock) {
  const missing = [];
  const updates = [];
  const moved = [];
  for (const r of (apply && apply.rows) || []) {
    const row = stockRow(stock, r.design, r.size, r.place);
    if (!row) {
      const neverThere = (!r.inOffice || r.inOffice.from === 0) && (!r.withCustomers || r.withCustomers.from === 0);
      if (neverThere) {
        missing.push({
          design: r.design, size: r.size, place: r.place,
          inOffice: r.inOffice ? r.inOffice.to : 0, withCustomers: r.withCustomers ? r.withCustomers.to : 0,
        });
      } else moved.push({ design: r.design, size: r.size, place: r.place, gone: true });
      continue;
    }
    let inOffice = num(row.in_office_qty);
    let withCustomers = num(row.with_customers_qty);
    let touched = false;
    if (r.inOffice) {
      if (inOffice === r.inOffice.from && r.inOffice.from !== r.inOffice.to) { inOffice = r.inOffice.to; touched = true; }
      else if (inOffice !== r.inOffice.to) moved.push({ design: r.design, size: r.size, place: r.place, field: 'with us', expected: r.inOffice, found: inOffice });
    }
    if (r.withCustomers) {
      if (withCustomers === r.withCustomers.from && r.withCustomers.from !== r.withCustomers.to) { withCustomers = r.withCustomers.to; touched = true; }
      else if (withCustomers !== r.withCustomers.to) moved.push({ design: r.design, size: r.size, place: r.place, field: 'with customers', expected: r.withCustomers, found: withCustomers });
    }
    if (touched) updates.push({ rowIndex: row.rowIndex, inOffice, withCustomers, withMarketers: num(row.with_marketers_qty) });
  }
  return { missing, updates, moved };
}

/**
 * The ledger rows the customer lines need (never one this request already
 * has on the ledger).
 *
 * The day a catalogue was given is written as an instant at noon of that
 * day, the form every other ledger row uses (a bare `2026-07-15` typed into
 * a sheet becomes a date cell, shown back in the sheet's own country
 * format). A line with no day leaves it empty: the catalogue then reads as
 * held since the day it was put on record.
 * @param {object} aj the request (with `apply`)
 * @param {Array<object>} ledgerRows catalogLedgerRepository rows, read afresh
 * @param {{requestId: string, approvedBy: string, requestedBy: string}} who
 * @returns {Array<object>} records for catalogLedgerRepository.appendMany
 */
function ledgerRowsOwed(aj, ledgerRows, who) {
  const mine = new Set((ledgerRows || [])
    .filter((r) => text(r.approval_request_id) === text(who.requestId))
    .map((r) => `${norm(r.recipient_name)}|${keyOf(r.design, r.catalog_size, r.warehouse)}`));
  const add = new Map((((aj && aj.apply) || {}).holdings || []).filter((h) => h.verdict === 'add').map((h) => [h.line, h]));
  return ((aj && aj.holdings) || [])
    .filter((h) => add.has(h.line))
    .map((h) => ({ ...h, customer: add.get(h.line).as || h.customer }))
    .filter((h) => !mine.has(`${norm(h.customer)}|${keyOf(h.design, h.size, h.place)}`))
    .map((h) => ({
      design: h.design, catalog_size: h.size, warehouse: h.place, quantity: h.qty,
      action: 'supply', recipient_type: 'customer', recipient_name: h.customer, status: 'active',
      date_out: h.since ? `${h.since}T12:00:00.000Z` : '', requested_by: text(who.requestedBy), approved_by: text(who.approvedBy),
      approval_request_id: text(who.requestId), notes: 'catalogue entry',
    }));
}

/**
 * The lines an approval left as they were, each with a short code for the
 * "…and N more" line.
 * @param {object} aj the request (with `apply`)
 * @returns {Array<{code: string, text: string}>}
 */
function leftLines(aj) {
  const apply = (aj && aj.apply) || { counts: [], holdings: [] };
  const byLine = (list) => new Map((list || []).map((x) => [x.line, x]));
  const cv = byLine(apply.counts);
  const hv = byLine(apply.holdings);
  const verdictOf = (map, line) => (map.get(line) || {}).verdict;
  const left = [];
  for (const c of (aj && aj.counts) || []) {
    const v = verdictOf(cv, c.line);
    const where = `${c.line}. ${c.design} ${c.size} at ${c.place}`;
    if (v === 'changed') left.push({ code: String(c.line), text: `${where}: the recorded number changed from ${c.was} to ${cv.get(c.line).now} since this was entered. Count again.` });
    if (v === 'doubled') left.push({ code: String(c.line), text: `${where}: the catalogue stock sheet holds more than one row for it. An admin must make them one row; then count again.` });
  }
  for (const h of (aj && aj.holdings) || []) {
    const v = verdictOf(hv, h.line);
    if (v === 'on_record') left.push({ code: String(h.line), text: `${h.line}. ${h.customer} already holds ${h.design} ${h.size} on record.` });
    if (v === 'no_customer') left.push({ code: String(h.line), text: `${h.line}. ${h.customer} is no longer on the customer list.` });
  }
  return left;
}

/**
 * What the approving admin and the person who entered it are told (plain
 * text, kept well inside one message).
 * @param {object} aj the request (with `apply`)
 * @returns {string}
 */
function report(aj) {
  const apply = (aj && aj.apply) || { counts: [], holdings: [] };
  const tally = (list, verdict) => (list || []).filter((x) => x.verdict === verdict).length;
  const set = tally(apply.counts, 'set');
  const asCounted = tally(apply.counts, 'same');
  const added = tally(apply.holdings, 'add');
  const left = leftLines(aj);
  const done = [];
  if (set) done.push(plural(set, 'count set', 'counts set'));
  if (asCounted) done.push(`${asCounted} already as counted`);
  if (added) done.push(plural(added, 'customer line added', 'customer lines added'));
  const lines = [`📥 Catalogue entry ${set || added ? 'saved' : 'closed'}.`, done.length ? done.join(' · ') : 'Nothing needed changing.'];
  if (left.length) {
    lines.push('', `⚠️ Left as they were (${left.length}):`,
      ...fitLines(left.map((l) => l.text), left.map((l) => l.code), { budget: 1400, moreBudget: 200 }));
  }
  return lines.join('\n');
}

module.exports = {
  MAX_LINES, CARD_ROOM, CHECK_CARD_MAX, RECORD_ROOM,
  rowsFromText, rowsFromSheet, read, hasLines, sendable, fits, partSize,
  checkCard, approvalSummary, detail, oneLine, entryHash, toActionJSON,
  decide, settle, ledgerRowsOwed, report, leftLines,
  dayFrom,
  _internals: { layOut, cellText, splitCommas, placeOf, customerOf, heldBy, recordedWithUs, stockRow, rowsOfKey, keyOf, fullLength },
};
