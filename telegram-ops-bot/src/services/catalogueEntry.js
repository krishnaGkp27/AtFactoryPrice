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
 *   - `read`        rows → an entry: what came in, customer lines, and what was not read (and why)
 *   - `checkCard` / `approvalSummary`    what the person and the admin are shown
 *   - `fits`        an entry must fit ONE approval card: the admin sees every line he approves
 *   - `decide`      at the approval: what each line does, on a fresh read
 *   - `settle`      the decision → the rows of the new load, all in ONE write
 *
 * The owner's rules (specs/CAT-E1_CATALOGUE_ENTRY.md, specs/CAT-L1_CATALOGUE_LOADS.md,
 * BUSINESS_RULES §23):
 *   L2  a line with no customer is an INBOUND: catalogues that came in. It
 *       ADDS; it never replaces a number. (CAT-L1, 05-Dec-2026: this
 *       replaces CAT-E1's D1, "a line with no customer is a COUNT".)
 *   L3  every approved entry is ONE load, named by the Lagos day it is
 *       approved and its request (utils/catalogueLoad);
 *   L1  a sheet has the four columns Place · Design · Big · Small, or the six
 *       of the typed lines; never both;
 *   L7  a sheet with a row that cannot be read is not sent; the same lines
 *       again are refused, naming the load they made;
 *   D4  a customer who is not on the customer list is not read.
 * Nothing is guessed: a line that breaks a rule is not read, and says why.
 */

const crypto = require('crypto');
const fmtDate = require('../utils/formatDate');
const { fitLines, joinWithin } = require('../utils/textBudget');
// One cell's text (characters that cannot be seen are dropped: text pasted
// from a chat often carries them, so `77019` with one hidden behind it is
// still 77019), and the one reading of "the same design, size and place".
// CAT-L1 step 1 — `keyOf` here is the three-part key of a LINE (design +
// size + place); a stock ROW is found with `isRow` and its load (earlier
// stock until the entry makes loads).
const { text, norm, placeKeyOf: keyOf, rowsOf, rowsAtPlace } = require('../utils/catalogueKey');
const catalogueLoad = require('../utils/catalogueLoad');

/**
 * A name from a sheet or from a person, safe OUTSIDE an entity of Telegram's
 * older Markdown: `* _ \` [` are escaped. Not `]` (that Markdown has no
 * escape for it and would print the backslash). Inside `*bold*` or
 * `_italic_` nothing is escaped at all, so such a name is never drawn there.
 */
const md = (v) => String(v == null ? '' : v).replace(/[*_`[]/g, '\\$&');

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
/** The long layout, the one typed lines use: by position when there is no row of column names. */
const LONG_FIELDS = ['design', 'size', 'place', 'quantity', 'customer', 'since'];
/** CAT-L1 L1 — the four-column sheet: Place · Design · Big · Small (how many came in). */
const WIDE_FIELDS = ['big', 'small'];
const FIELDS = [...LONG_FIELDS, ...WIDE_FIELDS];
const REQUIRED = ['design', 'size', 'place', 'quantity'];
const WIDE_REQUIRED = ['design', 'place'];
/** What the long layout has that the four-column sheet must not carry beside Big / Small. */
const LONG_ONLY = ['size', 'quantity', 'customer', 'since'];
const LAYOUTS = 'Place, Design, Big, Small (catalogues that came in), or Design, Size, Place, Quantity, Customer, Given on';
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
  // Not `Date` or `Day`: on a count sheet that is the day of the count, and
  // read as "given on" it would turn every count into a line with a day and
  // no customer.
  since: ['given on', 'given', 'date given', 'given date', 'since'],
  big: ['big', 'big catalogue', 'big catalog', 'big catalogues', 'big catalogs'],
  small: ['small', 'small catalogue', 'small catalog', 'small catalogues', 'small catalogs'],
};
const FIELD_WORDS = { design: 'Design', size: 'Size', place: 'Place', quantity: 'Quantity', customer: 'Customer', since: 'Given on', big: 'Big', small: 'Small' };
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

/** What a person sent, quoted back at them: one line, never longer than a card can carry. */
const quoted = (v) => {
  const t = text(v).replace(/\s+/g, ' ');
  return `"${t.length > 40 ? `${t.slice(0, 39)}…` : t}"`;
};
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sizeIcon = (size) => (norm(size) === 'big' ? '📘' : '📗');

/* ── a day, as a person writes it ──────────────────────────────────────── */

function iso(y, m, d) {
  if (y < 2000 || y > 2100) return ''; // not a year a catalogue was given in
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
/**
 * A year as written. Two digits are this century, but never a year that has
 * not come yet: `99` is not 2099 (a catalogue cannot have been given then),
 * it is not a day at all, and the line says so.
 */
const fullYear = (y) => {
  if (y >= 100) return y;
  return 2000 + y <= new Date().getUTCFullYear() ? 2000 + y : 0;
};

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

/** How many of the first filled rows are searched for the row that names the columns (a sheet may carry a title above it). */
const HEADER_SEARCH = 3;
/** A message at least this long is one part of a longer text Telegram cut in pieces (its limit is 4,096 characters). */
const SPLIT_PART = 4000;
/** What separates the 1904 date system of some workbooks from the usual one, in days. */
const DAYS_1904 = 1462;

/**
 * Lay raw rows of cells onto the fields. A row that names its columns is
 * used as the map and passed over (it is looked for among the first three
 * filled rows: a sheet may carry a title above it, and those rows are then
 * reported as not read); without one the cells are taken by position:
 * design, size, place, quantity, customer, day.
 *
 * CAT-L1 L1 — a row that names Big and / or Small (with Design and Place)
 * is the four-column sheet: each row below it is one place and design, with
 * how many Big and Small came in (`wide: true`). Only a row of column names
 * chooses that layout; it never mixes with Size, Quantity, Customer or
 * Given on.
 * @param {Array<{n: number, cells: Array<*>}>} raw  `n` = the line / sheet row number the person sees
 * @param {'Line'|'Row'} unit
 * @param {{date1904?: boolean}} [opts] `date1904`: the workbook counts its days from 1904
 * @returns {{rows: Array<object>, unit: string, fatal: string}}
 */
function layOut(raw, unit, opts = {}) {
  const filled = (raw || []).filter((r) => r && (r.cells || []).some((c) => cellText(c) !== ''));
  if (!filled.length) return { rows: [], unit, fatal: '' };
  const stop = (fatal) => ({ rows: [], unit, fatal });
  const u = unit.toLowerCase();
  let map = LONG_FIELDS.map((f, i) => [f, i]);
  let wide = false;
  let body = filled;
  let above = [];
  const passedOver = new Set();
  const namesColumns = (cells) => {
    const names = cells.map(headerField);
    return names[0] === 'design' || names.filter(Boolean).length >= 2;
  };
  const at = filled.slice(0, HEADER_SEARCH).findIndex((r) => namesColumns(r.cells));
  if (at >= 0) {
    // This row names the columns. Every name must be one the bot reads, and
    // each field is named once: a column it would have to ignore, or choose
    // between, is exactly where a wrong number comes from.
    const head = filled[at].cells;
    const first = head.map(headerField);
    const which = at === 0 ? `The first ${u}` : `${unit} ${filled[at].n}`;
    body = filled.slice(at + 1);
    above = filled.slice(0, at);
    const unknownAt = head.map((c, i) => (cellText(c) !== '' && !first[i] ? i : -1)).filter((i) => i >= 0);
    // A column with a name the bot does not read and NOTHING under it loses
    // nothing: it is passed over. One with something under it stops the entry.
    const unknown = unknownAt.filter((i) => body.some((r) => cellText(r.cells[i]) !== ''));
    if (unknown.length) {
      return stop(`${which} names a column the bot does not read: ${unknown.slice(0, 3).map((i) => quoted(cellText(head[i]))).join(', ')}. The columns are ${LAYOUTS}.`);
    }
    const twice = FIELDS.find((f) => first.filter((x) => x === f).length > 1);
    if (twice) {
      const names = head.map(cellText).filter((c, i) => first[i] === twice);
      return stop(`${which} names the ${FIELD_WORDS[twice].toLowerCase()} column twice (${names.slice(0, 3).map(quoted).join(' and ')}). Keep one.`);
    }
    wide = WIDE_FIELDS.some((f) => first.includes(f));
    if (wide) {
      const clash = LONG_ONLY.filter((f) => first.includes(f));
      if (clash.length) {
        const sizes = WIDE_FIELDS.filter((f) => first.includes(f)).map((f) => FIELD_WORDS[f]).join(' and ');
        return stop(`${which} names ${sizes} together with ${clash.map((f) => FIELD_WORDS[f]).join(', ')}. One sheet uses one layout: ${LAYOUTS}.`);
      }
    }
    const missing = (wide ? WIDE_REQUIRED : REQUIRED).filter((f) => !first.includes(f));
    if (missing.length) {
      return stop(`${which} names the columns, but there is no column called ${missing.map((f) => FIELD_WORDS[f]).join(', ')}.`);
    }
    map = FIELDS.filter((f) => first.includes(f)).map((f) => [f, first.indexOf(f)]);
    for (const i of unknownAt) passedOver.add(i);
  }
  const used = new Set([...map.map(([, i]) => i), ...passedOver]);
  // A sheet's day number counted from 1904 is brought to the usual count.
  const day = (cell) => (opts.date1904 && typeof cell === 'number' && Number.isFinite(cell) ? cell + DAYS_1904 : cell);
  const rows = [
    ...above.map((r) => ({ n: r.n, above: true })),
    ...body.map((r) => {
      const row = wide ? { n: r.n, wide: true } : { n: r.n };
      for (const [f, i] of map) row[f] = f === 'since' ? day(r.cells[i]) : cellText(r.cells[i]);
      for (const f of (wide ? ['design', 'place', ...WIDE_FIELDS] : LONG_FIELDS)) if (!(f in row)) row[f] = '';
      // A cell that belongs to no column is never dropped in silence.
      row.extra = r.cells.map((c, i) => (used.has(i) ? '' : cellText(c))).filter((c) => c !== '');
      return row;
    }),
  ];
  return { rows, unit, fatal: '' };
}

/**
 * The cells of one typed line: between tabs when it is a row copied out of a
 * spreadsheet, else between commas. A line is read by its tabs only when
 * that gives MORE cells than its commas do: a stray tab on a comma line is
 * a space, not a column.
 */
function cellsOfLine(line) {
  const filled = (cells) => cells.filter((c) => c !== '').length;
  const byComma = splitCommas(line.replace(/\t/g, ' ')).map((c) => c.trim());
  if (!line.includes('\t')) return byComma;
  const byTab = line.split('\t').map((c) => c.trim());
  return filled(byTab) > filled(byComma) ? byTab : byComma;
}

/**
 * Typed lines → rows. One line per entry; cells between commas, or between
 * tabs (rows copied out of a spreadsheet). Line numbers are the person's own.
 * @param {string} message
 */
function rowsFromText(message) {
  const raw = String(message == null ? '' : message).split(/\r?\n/).map((line, i) => ({ n: i + 1, cells: cellsOfLine(line) }));
  return layOut(raw, 'Line');
}

/**
 * Several typed messages, in the order they were sent → rows, numbered as
 * one text.
 *
 * Telegram cuts a text longer than 4,096 characters into several messages,
 * and some of its apps cut it wherever the limit falls: in the middle of a
 * line. `7002, Big, Store One, 12` can arrive as `…, 1` and `2`. So where a
 * full-size message is followed by another, the line before the cut and the
 * line after it are remembered as a `seam`; {@link read} refuses BOTH when
 * either of them is not a whole, valid line (a cut never leaves two).
 *
 * @param {string[]} messages
 * @returns {{rows: Array<object>, unit: string, fatal: string, seams: Array<[number, number]>}}
 */
function rowsFromMessages(messages) {
  const parts = (messages || []).map((m) => String(m == null ? '' : m).split(/\r?\n/));
  const seams = [];
  let offset = 0;
  parts.forEach((lines, i) => {
    const next = parts[i + 1];
    if (next && String(messages[i]).length >= SPLIT_PART) {
      let a = lines.length - 1;
      while (a >= 0 && !lines[a].trim()) a -= 1;
      let b = 0;
      while (b < next.length && !next[b].trim()) b += 1;
      if (a >= 0 && b < next.length) seams.push([offset + a + 1, offset + lines.length + b + 1]);
    }
    offset += lines.length;
  });
  return { ...rowsFromText(parts.map((lines) => lines.join('\n')).join('\n')), seams };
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
 * @param {{firstRow?: number, date1904?: boolean, csv?: boolean}} [opts]
 *   `date1904`: the workbook counts its days from 1904; `csv`: the file is a
 *   CSV, whose days are text and may have been written month first
 */
function rowsFromSheet(aoa, opts = {}) {
  const first = Number.isInteger(opts.firstRow) && opts.firstRow > 0 ? opts.firstRow : 1;
  const raw = (aoa || []).map((cells, i) => ({ n: first + i, cells: Array.isArray(cells) ? cells : [] }));
  return { ...layOut(raw, 'Row', { date1904: !!opts.date1904 }), csv: !!opts.csv };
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

/**
 * How many catalogues of design + size are with us at a place now: the sum
 * over every load, earlier stock included. Shown on the check card only.
 */
function withUsNow(stock, design, size, place) {
  return rowsAtPlace(stock, design, size, place).reduce((n, r) => n + num(r.in_office_qty), 0);
}

/** A line's quantity of the four-column sheet: '' or 0 = none (null); else the number, or the reason it is not one. */
function wideQty(cell) {
  const q = text(cell);
  if (q === '' || /^0+$/.test(q)) return { qty: null };
  if (!/^\d{1,6}$/.test(q)) return { why: `the quantity is a whole number, not ${quoted(cell)}` };
  const qty = parseInt(q, 10);
  if (qty > MAX_QTY) return { why: `the quantity ${qty} is too large` };
  return { qty };
}

/**
 * Rows → an entry.
 *
 * @param {{rows: Array<object>, unit: string, fatal: string}} laid  from rowsFromText / rowsFromSheet
 * @param {object} ctx
 * @param {string[]} ctx.designs    every design code the stock sheet or the catalogue stock knows
 * @param {string[]} ctx.places     every office / store / warehouse the bot knows
 * @param {string[]} [ctx.allPlaces] WH-R1 — the same, removed places included (lines are matched on it)
 * @param {string[]} [ctx.removed]   WH-R1 — warehouseRegistry keys of the removed places
 * @param {Array<object>} ctx.customers  customersRepository rows
 * @param {Array<object>} ctx.stock      catalogStockRepository rows
 * @param {Array<object>} ctx.held       catalogueHoldings.outstanding(...) records
 * @param {string} ctx.today        the Lagos day, YYYY-MM-DD
 * @param {Array<object>} [ctx.decided]  approvalQueueRepository.getResolved() rows: an entry
 *   identical to one approved within `ctx.repeatDays` is marked `repeat` (and cannot be sent)
 * @param {number} [ctx.repeatDays]  Settings CATALOG_ENTRY_REPEAT_DAYS
 * @returns {{unit: string, fatal: string, inbound: Array<object>, holdings: Array<object>, notRead: Array<{line: number, why: string, part?: string, kind?: string}>, repeat?: object}}
 */
function read(laid, ctx) {
  const out = readSeams(laid, ctx);
  if (hasLines(out) && ctx && Array.isArray(ctx.decided)) {
    const repeat = loadedBefore(entryHash(out), ctx.decided, { days: ctx.repeatDays, legacy: legacyHash(out) });
    if (repeat) out.repeat = repeat;
  }
  return out;
}

function readSeams(laid, ctx) {
  const first = readOnce(laid, ctx, null);
  const seams = (laid && laid.seams) || [];
  if (first.fatal || !seams.length) return first;
  // Where a long message was cut in two: a cut in the middle of a line never
  // leaves two whole, valid lines. If either line beside the cut is not
  // read, neither is (the other may be `…, 1` of a `…, 12`).
  const bad = new Map(first.notRead.map((x) => [x.line, x]));
  // line → how it was not read on its own (`{why, kind}`), or null when it read cleanly
  const cut = new Map();
  for (const [a, b] of seams) {
    if (bad.has(a) || bad.has(b)) { cut.set(a, bad.get(a) || null); cut.set(b, bad.get(b) || null); }
  }
  return cut.size ? readOnce(laid, ctx, cut) : first;
}

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `2026-07-15` → `15-Jul-2026`: a day shown with its whole year, where the year is the point. */
const longDay = (isoDay) => { const [y, m, d] = String(isoDay).split('-'); return `${d}-${MONTH_ABBR[Number(m) - 1]}-${y}`; };
/** A day cell quoted back as a person reads it: a sheet's day number is shown as the day it is. */
const dayQuoted = (v) => { const d = dayFrom(v); return d ? longDay(d) : quoted(cellText(v)); };
/** A day written in numbers only that reads two ways: `7/5/2026` is 7 May day first, 5 July month first. */
function twoWays(v) {
  const m = typeof v === 'string' ? text(v).match(/^(\d{1,2})[-/.](\d{1,2})[-/.](?:\d{2}|\d{4})$/) : null;
  return !!m && +m[1] <= 12 && +m[2] <= 12 && +m[1] !== +m[2];
}

/**
 * One reading of the rows. `cut`: the lines that sit beside a cut message
 * and are not to be read, each with how it was not read on its own
 * (`{why, kind}`; null when it read cleanly: then the cut is the only
 * reason). The kind is kept: an unknown place still lists the places.
 */
function readOnce(laid, ctx, cut) {
  const unit = (laid && laid.unit) || 'Line';
  const out = { unit, fatal: (laid && laid.fatal) || '', inbound: [], holdings: [], notRead: [], places: [...((ctx && ctx.places) || [])] };
  const rows = (laid && laid.rows) || [];
  if (out.fatal) return out;
  if (rows.length > MAX_LINES) {
    out.fatal = `This entry has ${rows.length} lines. One entry takes up to ${MAX_LINES}: send it in parts.`;
    out.tooMany = true;
    return out;
  }
  const seenInbound = new Map();
  const seenWide = new Map();
  const seenHolding = new Map();
  const no = (line, why, kind, part) => out.notRead.push({ line, why, ...(part ? { part } : {}), ...(kind ? { kind } : {}) });
  const came = (line, design, size, place, qty, part) => out.inbound.push({
    line, ...(part ? { part } : {}), design, size, place, qty, withUs: withUsNow(ctx.stock, design, size, place),
  });

  for (const r of rows) {
    const line = r.n;
    // A title above the row that names the columns is not an entry row: it never stops a sheet.
    if (r.above) { no(line, 'it is above the row that names the columns', 'above'); continue; }
    if (cut && cut.has(line)) {
      const own = cut.get(line);
      no(line, own
        ? `${own.why}. This line also sits where a long message was cut in two: send it again together with the line beside it`
        : 'a long message was cut in two here, and this line or the one beside it may have lost a part. Send both lines again',
      own ? own.kind : undefined);
      continue;
    }

    if (r.wide) {
      // CAT-L1 L1 — one place and design; how many Big and Small came in.
      const missing = WIDE_REQUIRED.filter((f) => text(r[f]) === '');
      if (missing.length) { no(line, `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`); continue; }
      if ((r.extra || []).length) { no(line, `there is something outside the columns Place, Design, Big, Small (${quoted(r.extra[0])}). Remove it, or give it one of those column names`); continue; }
      const design = canonical(ctx.designs, r.design);
      if (!design) { no(line, `design ${quoted(r.design)} is not in the stock sheet`); continue; }
      const place = placeOf(ctx.places, r.place);
      if (!place) { no(line, `place ${quoted(r.place)} is not known`, 'place'); continue; }
      const wkey = `${norm(design)}|${norm(place)}`;
      if (seenWide.has(wkey)) { no(line, `the same place and design as ${unit.toLowerCase()} ${seenWide.get(wkey)}. Put them on one row`); continue; }
      seenWide.set(wkey, line);
      const big = wideQty(r.big);
      const small = wideQty(r.small);
      if (big.why) no(line, big.why, undefined, 'Big');
      if (small.why) no(line, small.why, undefined, 'Small');
      if (big.why || small.why) {
        // The size that WAS read is still shown; the row is not read whole, so a sheet stops.
        if (big.qty) came(line, design, 'Big', place, big.qty, 'Big');
        if (small.qty) came(line, design, 'Small', place, small.qty, 'Small');
        continue;
      }
      if (!big.qty && !small.qty) { no(line, 'no Big and no Small: write how many came in'); continue; }
      if (big.qty) came(line, design, 'Big', place, big.qty, 'Big');
      if (small.qty) came(line, design, 'Small', place, small.qty, 'Small');
      continue;
    }

    const missing = REQUIRED.filter((f) => text(r[f]) === '');
    if (missing.length) { no(line, `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`); continue; }
    if ((r.extra || []).length) {
      no(line, unit === 'Line'
        ? `there are more cells than columns (${quoted(r.extra[0])}). A name with a comma in it goes inside "quotes"`
        : `there is something outside the six columns (${quoted(r.extra[0])}). Remove it, or give it one of the column names`);
      continue;
    }

    const design = canonical(ctx.designs, r.design);
    if (!design) { no(line, `design ${quoted(r.design)} is not in the stock sheet`); continue; }
    const size = SIZES[norm(r.size)];
    if (!size) { no(line, `the size is Big or Small, not ${quoted(r.size)}`); continue; }
    // WH-R1 — matched on every place, so a prefix never lands on another one; a removed place is refused.
    const place = placeOf(ctx.allPlaces || ctx.places, r.place);
    if (place && (ctx.removed || []).includes(require('./warehouseRegistry').key(place))) { no(line, `place ${quoted(r.place)} was removed`, 'place'); continue; }
    if (!place) { no(line, `place ${quoted(r.place)} is not known`, 'place'); continue; }
    const q = text(r.quantity);
    if (!/^\d{1,6}$/.test(q)) { no(line, `the quantity is a whole number, not ${quoted(r.quantity)}`); continue; }
    const qty = parseInt(q, 10);
    if (qty > MAX_QTY) { no(line, `the quantity ${qty} is too large`); continue; }

    const dayGiven = r.since instanceof Date || typeof r.since === 'number' || text(r.since) !== '';
    if (text(r.customer) === '') {
      // A day with nobody named is a customer line that lost its customer
      // (one comma too many, an empty cell in the sheet): never an inbound.
      if (dayGiven) { no(line, `a day is given (${dayQuoted(r.since)}) but no customer. A line of catalogues that came in has neither; a customer line has the name before the day`); continue; }
      // CAT-L1 L2 — an inbound ADDS: 0 adds nothing, so it is not a line.
      if (qty < 1) { no(line, 'the quantity is 0, which adds nothing. A line of catalogues that came in needs 1 or more'); continue; }
      const key = keyOf(design, size, place);
      if (seenInbound.has(key)) { no(line, `the same design, size and place as ${unit.toLowerCase()} ${seenInbound.get(key)}. Put them on one line`); continue; }
      seenInbound.set(key, line);
      came(line, design, size, place, qty);
      continue;
    }

    const who = customerOf(ctx.customers, r.customer);
    if (!who.customer) { no(line, who.why); continue; }
    if (qty < 1) { no(line, 'a customer line needs a quantity of 1 or more'); continue; }
    let since = '';
    if (dayGiven) {
      // A CSV's days are text, and a sheet set to another country writes
      // them month first. Day first is the reading here, but in a CSV a day
      // that reads both ways is not guessed.
      if (laid && laid.csv && twoWays(r.since)) {
        no(line, `the day ${quoted(r.since)} can be read two ways in a CSV file (day first or month first). Write the month as a word, like 05-Jul-2026`);
        continue;
      }
      since = dayFrom(r.since);
      if (!since) { no(line, `the day ${quoted(cellText(r.since))} is not a date. Write it like 15-Jul-2026`); continue; }
      if (ctx.today && since > ctx.today) { no(line, `the day ${longDay(since)} is in the future`); continue; }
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
    // CAT-L1 — the customer line belongs to the load this entry makes.
    out.holdings.push({ line, design, size, place, qty, customer, since });
  }
  return out;
}

/** True when at least one line can be sent for approval. */
function hasLines(entry) {
  return !!entry && !entry.fatal && (inboundOf(entry).length + holdingsOf(entry).length) > 0;
}

/**
 * CAT-L1 L7 — the rows of a SHEET that were not read (a title above the row
 * of column names is not one of them). While there is one, the sheet is not
 * sent: a row the admin never sees is a load that is not whole.
 */
function rowsNotRead(entry) {
  if (!entry || entry.unit !== 'Row') return [];
  return [...new Set((entry.notRead || []).filter((x) => x.kind !== 'above').map((x) => x.line))];
}

/**
 * May this entry be sent for approval? It has lines and all of them fit one
 * approval card; a sheet had no row that was not read; and the same lines
 * were not loaded already ({@link loadedBefore}).
 */
function sendable(entry) {
  return hasLines(entry) && fits(entry) && !entry.repeat && !rowsNotRead(entry).length;
}

/* ── what people are shown ─────────────────────────────────────────────── */

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const sinceWord = (since) => (since ? `since ${fmtDate.short(since)}` : 'day not given');
const same = (v) => v;

/** The lines that came in (CAT-L1). */
const inboundOf = (aj) => ((aj && Array.isArray(aj.inbound)) ? aj.inbound : []);
const holdingsOf = (aj) => ((aj && Array.isArray(aj.holdings)) ? aj.holdings : []);
/**
 * The count lines of a request entered BEFORE CAT-L1 (`counts`, each with
 * the number it found recorded, `was`). Such a request is never applied
 * ({@link oldRule}); its lines are still shown, so it can be rejected.
 */
const oldCountsOf = (aj) => ((aj && !Array.isArray(aj.inbound) && Array.isArray(aj.counts)) ? aj.counts : []);
/**
 * Was this request entered under the old rule (a count replaces the number)?
 * It is not applied: the approval says to reject it and enter it again.
 * @param {object} aj
 * @returns {boolean}
 */
const oldRule = (aj) => oldCountsOf(aj).length > 0;
/** Every line of a request or an entry, for the counts on its cards. */
const lineCount = (aj) => inboundOf(aj).length + holdingsOf(aj).length + oldCountsOf(aj).length;

/** `1. 77019 · 📘 Big · IDUMOTA · <tail>`; `esc` escapes the names for the screen it is drawn on. */
function countLine(c, tail, esc) {
  return `${c.line}. ${esc(c.design)} · ${sizeIcon(c.size)} ${c.size} · ${esc(c.place)} · ${tail}`;
}
/** The check card's line of catalogues that came in: `+3 · with us now 1`. */
const inboundCheckLine = (c, esc) => countLine(c, `+${c.qty} · with us now ${num(c.withUs)}`, esc);
/**
 * The admins' line: what it adds, and how many were with us at that place
 * (every load) when it was entered: `+3 · was 1`. Kept short: the lines of
 * an entry must fit ONE approval card.
 */
const inboundLine = (c, esc) => countLine(c, `+${c.qty}${c.withUs == null ? '' : ` · was ${num(c.withUs)}`}`, esc);
/** An old request's count line: `1 → 3`. */
const oldCountLine = (c, esc) => countLine(c, `${c.was} → ${c.qty}`, esc);
/** `4. 77019 · 📘 Big ×2 · Bello Fabrics · since 15-Jul-26 · from IDUMOTA`. */
function holdingLine(h, esc) {
  return `${h.line}. ${esc(h.design)} · ${sizeIcon(h.size)} ${h.size} ×${h.qty} · ${esc(h.customer)} · ${sinceWord(h.since)} · from ${esc(h.place)}`;
}
/** A line's short name for "…and N more": `5`, or `5 Big` for one size of a four-column row. */
const codeOf = (x) => (x.part ? `${x.line} ${x.part}` : String(x.line));
/**
 * A block of lines within its room. What does not fit is named by its line
 * number on one closing line, never cut in the middle.
 */
function block(items, lineOf, budget) {
  return fitLines(items.map(lineOf), items.map(codeOf), { budget, moreBudget: 150 });
}

/** The load an approval made, as the cards name it: `05-Dec-2026 · R-4F72`. */
function loadShown(aj) {
  const load = aj && aj.apply && aj.apply.load;
  return load && load.name ? catalogueLoad.label(load.name, { withRef: true }) : '';
}

/**
 * What the admins are shown: every line with what it adds, as PLAIN text
 * (each screen escapes it for its own markup: the message admins are sent,
 * 🛂 Approvals, the hourly reminder).
 *
 * An entry is only ever sent when all of it fits ({@link fits}), so nothing
 * is left out here. The budgets below are a last guard for a request that
 * did not come through the door: the lines that fit, then the rest named by
 * number, never a card Telegram would refuse.
 *
 * @param {object} aj the request (or an entry: the same `inbound` / `holdings`)
 * @param {{decided?: boolean}} [opts] `decided`: the record of a request already
 *   approved or rejected: the load it made and what the approval left as it
 *   was are listed too
 * @returns {string}
 */
function approvalSummary(aj, opts = {}) {
  const inbound = inboundOf(aj);
  const holdings = holdingsOf(aj);
  const counts = oldCountsOf(aj);
  const n = lineCount(aj);
  const parts = [counts.length
    ? `📥 Catalogue entry · ${plural(n, 'line', 'lines')}`
    : `📥 Catalogue entry · new load · ${plural(n, 'line', 'lines')}`];
  const load = loadShown(aj);
  if (load) parts.push(`Load ${load}`);
  const whole = fullLength(aj) <= CARD_ROOM;
  const lines = inbound.length + counts.length;
  if (inbound.length) parts.push('📥 Came in', ...block(inbound, (c) => inboundLine(c, same), whole ? Infinity : (holdings.length ? 1900 : 3000)));
  if (counts.length) parts.push('🏬 Counted (old rule)', ...block(counts, (c) => oldCountLine(c, same), whole ? Infinity : (holdings.length ? 1900 : 3000)));
  if (holdings.length) parts.push('👤 With customers', ...block(holdings, (h) => holdingLine(h, same), whole ? Infinity : (lines ? 1100 : 3000)));
  if (aj && aj.source === 'sheet' && aj.fileName) parts.push(`Sent as a sheet: ${text(aj.fileName)}`);
  if (!opts.decided && !(aj && aj.apply && aj.apply.doneAt) && counts.length) parts.push(OLD_RULE_CARD);
  // Saved, and only the request itself stayed open (marking it approved is
  // what failed): the waiting card says so before anyone taps ❌ Reject.
  if (!opts.decided && aj && aj.apply && aj.apply.doneAt) {
    const day = dayFrom(new Date(aj.apply.doneAt)); // the Lagos day of the write, not the UTC one
    parts.push(`✅ Already saved by an approval${day ? ` on ${fmtDate.short(day)}` : ''}. Only the request is still open: ✅ Approve closes it (❌ Reject is refused).`);
  }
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

/** What a waiting request entered under the old rule says on its card. */
const OLD_RULE_CARD = '⚠️ Entered under the old rule: these lines replace a count. A catalogue entry now adds a new load, so this one cannot be approved. Reject it and enter it again.';

/** What the record of a decided entry may take of one message (the screen that draws it adds a line or two of its own). */
const RECORD_ROOM = 3700;

/**
 * Every line of an entry, with nothing cut, exactly as the approval card
 * prints it: the measure of whether it fits one card.
 */
function fullLength(entry) {
  const lines = [
    ...inboundOf(entry).map((c) => inboundLine(c, same)),
    ...oldCountsOf(entry).map((c) => oldCountLine(c, same)),
    ...holdingsOf(entry).map((h) => holdingLine(h, same)),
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
  const n = lineCount(entry);
  if (!n) return 0;
  const per = Math.floor((n * CARD_ROOM) / fullLength(entry));
  return Math.max(10, Math.floor(per / 5) * 5);
}

/**
 * The sentence for lines that were already loaded: `This sheet was already
 * loaded on 05-Dec-2026 (R-4F72). Nothing was added.`
 * @param {{day: string, ref: string}} repeat from {@link loadedBefore}
 * @param {boolean} sheet a sheet (else typed lines)
 * @returns {string}
 */
function repeatText(repeat, sheet) {
  const when = repeat.day ? ` on ${longDay(repeat.day)}` : '';
  return `${sheet ? 'This sheet was' : 'These lines were'} already loaded${when}${repeat.ref ? ` (${repeat.ref})` : ''}. Nothing was added.`;
}

/**
 * The check card: what was read, and what was not and why (Markdown).
 * @param {object} entry from {@link read}
 * @param {number} [maxLen] the room the card has (a notice above it and a
 *   line below it take some of one message's 4,096 characters)
 * @returns {string}
 */
function checkCard(entry, maxLen = CHECK_CARD_MAX) {
  if (entry.fatal) return `📥 *Catalogue entry*\n\n⚠️ ${md(entry.fatal)}\n\nNothing was read.`;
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
  const inbound = inboundOf(entry);
  const holdings = holdingsOf(entry);
  const readCount = inbound.length + holdings.length;
  // Counted by the person's own lines (a four-column row gives a Big and a
  // Small line: it is ONE row read, as the person sees it on the sheet).
  const distinct = (list) => new Set(list.map((x) => x.line)).size;
  const readLines = distinct([...inbound, ...holdings]);
  const notReadLines = distinct(entry.notRead);
  const head = `📥 *Catalogue entry* · ${plural(readLines, `${unit.toLowerCase()} read`, `${unit.toLowerCase()}s read`)}`
    + (notReadLines ? `, ${notReadLines} not read` : '');
  const parts = [head];
  if (readCount > 0 && !fits(entry)) {
    parts.push(`⚠️ This is too long for one approval card: an admin must be able to read every line.\nSend it in parts of about ${partSize(entry)} lines.`);
  } else {
    if (readCount > 0) parts.push('This makes a new load, named on the day it is approved.');
    if (inbound.length) {
      parts.push(['📥 *Came in*', ...block(inbound, (c) => inboundCheckLine(c, md), budget.counts)].join('\n'));
    }
    if (holdings.length) {
      parts.push(['👤 *With customers*', ...block(holdings, (h) => holdingLine(h, md), budget.holdings)].join('\n'));
    }
  }
  if (entry.notRead.length) {
    const lines = ['⚠️ *Not read*', ...block(entry.notRead, (x) => `${unit} ${x.line}${x.part ? ` ${x.part}` : ''}: ${md(x.why)}`, budget.notRead)];
    if (entry.notRead.some((x) => x.kind === 'place') && (entry.places || []).length) {
      lines.push(`Places: ${joinWithin((entry.places || []).map(md), 300, ' · ')}`);
    }
    parts.push(lines.join('\n'));
  }
  const stopped = rowsNotRead(entry);
  if (readCount > 0 && stopped.length) {
    parts.push(`⚠️ ${stopped.length === 1 ? '1 row of the sheet was' : `${stopped.length} rows of the sheet were`} not read, so nothing can be sent. Correct the sheet and send it again.`);
  }
  if (readCount > 0 && entry.repeat) parts.push(`⚠️ ${md(repeatText(entry.repeat, unit === 'Row'))}`);
  if (!readCount) parts.push(entry.notRead.length ? '_Nothing could be read. Correct the lines and send them again._' : '_Nothing was found in what you sent._');
  return parts.join('\n\n');
}

/** `4 lines (3 came in · 1 with customers)`: the entry counted, for receipts and lists of requests. */
function detail(aj) {
  const c = inboundOf(aj).length;
  const o = oldCountsOf(aj).length;
  const h = holdingsOf(aj).length;
  const bits = [];
  if (c) bits.push(`${c} came in`);
  if (o) bits.push(`${o} counted`);
  if (h) bits.push(`${h} with customers`);
  return `${plural(c + o + h, 'line', 'lines')}${bits.length ? ` (${bits.join(' · ')})` : ''}`;
}
/** `Catalogue entry · 4 lines (3 came in · 1 with customers)`. */
function oneLine(aj) {
  return `Catalogue entry · ${detail(aj)}`;
}

/**
 * The same lines sent twice have the same fingerprint (order does not
 * matter). An entry of loads never has the fingerprint of an entry made
 * under the old rule (a count): the same numbers meant something else then.
 */
function entryHash(entry) {
  const lines = [
    ...inboundOf(entry).map((c) => `i|${keyOf(c.design, c.size, c.place)}|${c.qty}`),
    ...oldCountsOf(entry).map((c) => `c|${keyOf(c.design, c.size, c.place)}|${c.qty}`),
    ...holdingsOf(entry).map((h) => `h|${keyOf(h.design, h.size, h.place)}|${h.qty}|${norm(h.customer)}|${h.since || ''}`),
  ].sort();
  if (!oldCountsOf(entry).length) lines.unshift('load');
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}

/**
 * The fingerprint the same lines had under the old rule (CAT-E1, a count):
 * exactly that formula — every line that came in as `c|…`, the holdings as
 * `h|…`, no `load`. An entry approved as a count within the window is still
 * "the same lines again" ({@link loadedBefore} `opts.legacy`).
 */
function legacyHash(entry) {
  const lines = [
    ...inboundOf(entry).map((c) => `c|${keyOf(c.design, c.size, c.place)}|${c.qty}`),
    ...oldCountsOf(entry).map((c) => `c|${keyOf(c.design, c.size, c.place)}|${c.qty}`),
    ...holdingsOf(entry).map((h) => `h|${keyOf(h.design, h.size, h.place)}|${h.qty}|${norm(h.customer)}|${h.since || ''}`),
  ].sort();
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** An approved entry of loads whose approval added nothing (every line left as it was): it loaded nothing. */
function addedNothing(aj) {
  const a = aj && aj.apply;
  // No record of what the approval did = taken as loaded (fail safe).
  if (!a || aj.kind !== 'load' || (!Array.isArray(a.inbound) && !Array.isArray(a.holdings))) return false;
  const added = (list) => (Array.isArray(list) ? list : []).some((x) => x && x.verdict === 'add');
  return !added(a.inbound) && !added(a.holdings);
}

/** Settings CATALOG_ENTRY_REPEAT_DAYS as a number of days: 0 = never; a cell that is not a number is the 30-day default. */
function repeatDaysOf(value) {
  if (value == null || String(value).trim() === '') return 30;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30;
}

/**
 * CAT-L1 L7 — an APPROVED entry with this fingerprint, approved within
 * `days` (0 = never looked for): the newest one, or null.
 *
 * Only an approved entry counts (a rejected one loaded nothing; a waiting
 * one is the approval gate's open twin). An approval whose time cannot be
 * read is taken as recent: a load is never let in twice on a guess.
 *
 * @param {string} hash   {@link entryHash}
 * @param {Array<object>} decided approvalQueueRepository.getResolved() rows
 * An approved entry whose approval added nothing at all is passed over (it
 * loaded nothing; entering it again is the way to load it).
 *
 * @param {{days?: number, now?: number, except?: string, legacy?: string}} [opts] `except`: a request id to pass over (the one being approved);
 *   `legacy`: {@link legacyHash} of the same entry, matched against requests approved under the old rule
 * @returns {{requestId: string, day: string, ref: string}|null}
 */
function loadedBefore(hash, decided, opts = {}) {
  const days = repeatDaysOf(opts.days == null ? 30 : opts.days);
  if (!hash || !days) return null;
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  let best = null;
  for (const r of decided || []) {
    if (!r || norm(r.status) !== 'approved') continue;
    const aj = r.actionJSON;
    if (!aj || aj.action !== 'catalog_entry') continue;
    // The same lines, or (an entry approved under the old rule, a count) the same lines as that rule read them.
    const same = aj.entryHash === hash || (!!opts.legacy && aj.kind !== 'load' && aj.entryHash === opts.legacy);
    if (!same || addedNothing(aj)) continue;
    if (opts.except && String(r.requestId) === String(opts.except)) continue;
    const at = (aj.apply && aj.apply.doneAt) || r.resolvedAt || '';
    const t = Date.parse(at);
    if (Number.isFinite(t) && now - t > days * 86400000) continue;
    const day = (aj.apply && aj.apply.load && aj.apply.load.day) || (Number.isFinite(t) ? dayFrom(new Date(t)) : '');
    const when = Number.isFinite(t) ? t : Infinity;
    if (!best || when > best.when) best = { requestId: String(r.requestId), day, ref: catalogueLoad.shortOf(r.requestId), when };
  }
  if (!best) return null;
  const { when, ...found } = best; // eslint-disable-line no-unused-vars
  return found;
}

/**
 * The request an entry becomes.
 * @param {object} entry from {@link read}
 * @param {{userId: string, source: 'typed'|'sheet', fileName?: string, fileId?: string, date: string}} meta
 *   `fileId`: the sheet's Telegram file id, kept so the admin can open the very file
 */
function toActionJSON(entry, meta) {
  return {
    action: 'catalog_entry',
    kind: 'load',
    source: meta.source,
    // By whole characters (an emoji cut in half reaches the admin as another character).
    ...(meta.fileName ? { fileName: Array.from(text(meta.fileName)).slice(0, 80).join('') } : {}),
    ...(meta.fileId ? { sheet_file_id: String(meta.fileId) } : {}),
    entryHash: entryHash(entry),
    inbound: inboundOf(entry).map((c) => ({
      line: c.line, ...(c.part ? { part: c.part } : {}), design: c.design, size: c.size, place: c.place, qty: c.qty, withUs: num(c.withUs),
    })),
    holdings: holdingsOf(entry).map((h) => ({ line: h.line, design: h.design, size: h.size, place: h.place, qty: h.qty, customer: h.customer, since: h.since || '' })),
    requestedBy: String(meta.userId),
    date: meta.date,
  };
}

/* ── the approval ──────────────────────────────────────────────────────── */

/**
 * The approval: what each line does, decided against the sheets as they are
 * at the tap (read afresh, under the catalogue lock). CAT-L1: the entry is
 * ONE new load (`now.load`).
 *
 *  - a line that came in → `add`: it goes on the new load's row of its
 *    design + size + place;
 *  - a customer line → `add` on the same new load's row, unless the holding
 *    is on record by now (`on_record`) or the customer is no longer on the
 *    list (`no_customer`): those are left alone and named.
 *
 * `rows` are the new load's rows, one per design + size + place, each with
 * how many are in the office and with customers.
 *
 * @param {object} aj the request (entered under CAT-L1: never {@link oldRule})
 * @param {{stock: Array<object>, held: Array<object>, customers: Array<object>, load: string}} now
 * @returns {{inbound: Array<object>, holdings: Array<object>, rows: Array<object>, load: string}}
 */
function decide(aj, now) {
  const load = text(now && now.load);
  const rows = new Map();
  const rowFor = (design, size, place) => {
    const key = keyOf(design, size, place);
    if (!rows.has(key)) rows.set(key, { design, size, place, inOffice: 0, withCustomers: 0 });
    return rows.get(key);
  };
  const inbound = inboundOf(aj).map((c) => {
    rowFor(c.design, c.size, c.place).inOffice += num(c.qty);
    return { line: c.line, ...(c.part ? { part: c.part } : {}), verdict: 'add' };
  });
  const holdings = holdingsOf(aj).map((h) => {
    const who = customerOf(now.customers, h.customer);
    if (!who.customer) return { line: h.line, verdict: 'no_customer' };
    if (heldBy(now.held, who.customer, h.design, h.size)) return { line: h.line, verdict: 'on_record' };
    rowFor(h.design, h.size, h.place).withCustomers += num(h.qty);
    // The customer as the list names them NOW (a customer renamed or merged
    // since the entry was made is written under the name they go by today).
    const name = text(who.customer.name);
    return { line: h.line, verdict: 'add', ...(name && name !== h.customer ? { as: name } : {}) };
  });
  return { inbound, holdings, rows: [...rows.values()], load };
}

/**
 * A decision against the catalogue stock it was made on → what to write.
 *
 * Every row of a new load is a NEW row (`missing`): a load is never written
 * onto a row that is there. A row of that design + size + place AND that
 * load already on the sheet can only be this request's own load, written
 * before; the approval looks for that first and writes nothing again. Here
 * it is a guard: `moved` names it, and the approval then writes nothing.
 *
 * @param {{rows: Array<object>, load: string}} plan  from {@link decide}
 * @param {Array<object>} stock catalogStockRepository rows: the read the decision was made on
 * @returns {{missing: Array<object>, updates: Array<object>, moved: Array<object>}}
 *   `missing`: `{design, size, place, load, inOffice, withCustomers}`.
 */
function settle(plan, stock) {
  const load = text(plan && plan.load);
  const missing = [];
  const moved = [];
  for (const r of (plan && plan.rows) || []) {
    if (rowsOf(stock, r.design, r.size, r.place, load).length) {
      moved.push({ design: r.design, size: r.size, place: r.place, load });
      continue;
    }
    missing.push({ design: r.design, size: r.size, place: r.place, load, inOffice: r.inOffice, withCustomers: r.withCustomers });
  }
  return { missing, updates: [], moved };
}

/**
 * The ledger rows the customer lines need (never one this request already
 * has on the ledger), each in the load the entry makes.
 *
 * The day a catalogue was given is written as an instant at noon of that
 * day, the form every other ledger row uses (a bare `2026-07-15` typed into
 * a sheet becomes a date cell, shown back in the sheet's own country
 * format). A line with no day leaves it empty: the catalogue then reads as
 * held since the day it was put on record.
 * @param {object} aj the request (with `apply`, and `apply.load`)
 * @param {Array<object>} ledgerRows catalogLedgerRepository rows, read afresh
 * @param {{requestId: string, approvedBy: string, requestedBy: string}} who
 * @returns {Array<object>} records for catalogLedgerRepository.appendOp
 */
function ledgerRowsOwed(aj, ledgerRows, who) {
  // A guard: the approval stops before this when the request already has
  // rows on the ledger, so `mine` is empty whenever this is reached. Kept so
  // that no caller can ever write a customer's row twice.
  const mine = new Set((ledgerRows || [])
    .filter((r) => text(r.approval_request_id) === text(who.requestId))
    .map((r) => `${norm(r.recipient_name)}|${keyOf(r.design, r.catalog_size, r.warehouse)}`));
  const apply = (aj && aj.apply) || {};
  const load = text(apply.load && apply.load.name);
  const add = new Map((apply.holdings || []).filter((h) => h.verdict === 'add').map((h) => [h.line, h]));
  return holdingsOf(aj)
    .filter((h) => add.has(h.line))
    .map((h) => ({ ...h, customer: add.get(h.line).as || h.customer }))
    .filter((h) => !mine.has(`${norm(h.customer)}|${keyOf(h.design, h.size, h.place)}`))
    .map((h) => ({
      design: h.design, catalog_size: h.size, warehouse: h.place, quantity: h.qty,
      action: 'supply', recipient_type: 'customer', recipient_name: h.customer, status: 'active',
      date_out: h.since ? `${h.since}T12:00:00.000Z` : '', requested_by: text(who.requestedBy), approved_by: text(who.approvedBy),
      approval_request_id: text(who.requestId), notes: 'catalogue entry', load,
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
  // The record of a request decided under the old rule (a count) keeps its own words.
  for (const c of oldCountsOf(aj)) {
    const v = verdictOf(cv, c.line);
    const where = `${c.line}. ${c.design} ${c.size} at ${c.place}`;
    if (v === 'changed') left.push({ code: String(c.line), text: `${where}: the recorded number changed from ${c.was} to ${cv.get(c.line).now} since this was entered. Count again.` });
    if (v === 'doubled') left.push({ code: String(c.line), text: `${where}: the catalogue stock sheet holds more than one row for it. An admin must make them one row; then count again.` });
  }
  for (const h of holdingsOf(aj)) {
    const v = verdictOf(hv, h.line);
    if (v === 'on_record') left.push({ code: String(h.line), text: `${h.line}. ${h.customer} already holds ${h.design} ${h.size} on record.` });
    if (v === 'no_customer') left.push({ code: String(h.line), text: `${h.line}. ${h.customer} is no longer on the customer list.` });
    if (v === 'doubled') left.push({ code: String(h.line), text: `${h.line}. ${h.customer}, ${h.design} ${h.size} from ${h.place}: the catalogue stock sheet holds more than one row for that design, size and place. An admin must make them one row; then enter it again.` });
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
  const left = leftLines(aj);
  const lines = [];
  if (apply.load || Array.isArray(apply.inbound)) {
    const came = tally(apply.inbound, 'add');
    const added = tally(apply.holdings, 'add');
    const done = [];
    if (came) done.push(plural(came, 'line came in', 'lines came in'));
    if (added) done.push(plural(added, 'customer line added', 'customer lines added'));
    const load = loadShown(aj);
    if (came || added) lines.push(`📥 Catalogue entry saved.${load ? `\nLoad ${load}` : ''}`, done.join(' · '));
    else lines.push('📥 Catalogue entry closed.', 'Nothing was added.');
  } else {
    // The record of a request decided under the old rule (a count).
    const set = tally(apply.counts, 'set');
    const asCounted = tally(apply.counts, 'same');
    const added = tally(apply.holdings, 'add');
    const done = [];
    if (set) done.push(plural(set, 'count set', 'counts set'));
    if (asCounted) done.push(`${asCounted} already as counted`);
    if (added) done.push(plural(added, 'customer line added', 'customer lines added'));
    lines.push(`📥 Catalogue entry ${set || added ? 'saved' : 'closed'}.`, done.length ? done.join(' · ') : 'Nothing needed changing.');
  }
  if (left.length) {
    lines.push('', `⚠️ Left as they were (${left.length}):`,
      ...fitLines(left.map((l) => l.text), left.map((l) => l.code), { budget: 1400, moreBudget: 200 }));
  }
  return lines.join('\n');
}

module.exports = {
  MAX_LINES, CARD_ROOM, CHECK_CARD_MAX, RECORD_ROOM,
  rowsFromText, rowsFromMessages, rowsFromSheet, read, hasLines, sendable, fits, partSize, rowsNotRead,
  checkCard, approvalSummary, detail, oneLine, entryHash, legacyHash, toActionJSON,
  oldRule, loadedBefore, repeatText, repeatDaysOf,
  decide, settle, ledgerRowsOwed, report, leftLines,
  dayFrom, md, longDay,
  _internals: { layOut, cellText, splitCommas, cellsOfLine, placeOf, customerOf, heldBy, withUsNow, keyOf, fullLength, SPLIT_PART },
};
