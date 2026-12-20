'use strict';

/**
 * CAT-E1 (04-Dec-2026) — 📥 Catalogue Entry: the door.
 *
 * Owner, approving the catalogue screens (CAT-H1): "There will be entries
 * made for this through one admin approval, entered by one of the employees
 * in the company as a sheet or in the typing." On the layout and its five
 * choices: "Go with your recommendations and deploy".
 *
 * One door, two ways in, one check card:
 *   - typed lines, one per entry: `design, size, place, quantity` and, for a
 *     catalogue a customer holds, the customer's name and the day it was given;
 *   - a sheet (.xlsx or .csv): the four columns Place · Design · Big · Small
 *     (CAT-L1 L1; 📄 sends a ready file), or the six columns of the typed lines.
 * The card shows what was read, and what was not and why. ✅ Submit raises
 * ONE request (`catalog_entry`), one admin approves, and only then is
 * anything saved (services/catalogueEntryApply).
 *
 * CAT-L1 (owner, 05-Dec-2026): what comes in ADDS, as one new load named on
 * the day it is approved. A sheet with a row that cannot be read is not
 * sent at all; the same lines again are refused, naming the load they made
 * (Settings CATALOG_ENTRY_REPEAT_DAYS). The sheet's Telegram file id rides
 * the request, so the admin can open the very file.
 *
 * The rules of a line live in services/catalogueEntry (pure). This file is
 * the session, the messages, the file, and the request.
 *
 * WHO: every admin, and an active employee whose department lists the tile
 * `catalog_entry`. Checked at the tile, at every tap, at every typed line
 * and at every file (the menu only hides a tile; it does not guard it). A
 * check that cannot be made (a sheet did not answer) is not a "no": the
 * entry is kept, and the card offers 🔄 Try again. ❌ Cancel needs no check.
 *
 * WHERE: the person's own chat with the bot, the one the door was opened
 * in. What they write in a group while the door is open is not the entry.
 *
 * ONE THING AT A TIME. A message, a file and a tap of one person are each
 * finished before the next begins ({@link inTurn}). So a tap never meets a
 * card that is half drawn, and "the card at the bottom" is always one card.
 * Only the lines of a typed message join the entry at once, before their
 * turn: Telegram cuts a long text into several messages, and every part
 * must be in the entry by the time the first one is read.
 *
 * THE ENTRY IS WHAT THE CARD SHOWS. ✅ Submit sends the entry the card at
 * the bottom was drawn from, and nothing else: lines that arrived after it
 * was drawn wait for their own card (`rev`, `entryRev`).
 *
 * TYPED LINES ADD UP, in the order they were sent. A card that can be sent
 * is never spoiled by what comes after it: lines that would make the entry
 * too long for one approval card are not added, the card stays, and the
 * entry then takes no more lines (the rest is a new entry). A sheet
 * REPLACES whatever was there. Lines typed onto a sheet's card are not
 * mixed in. ✏️ Send again starts over. While the door is open every typed
 * line is the entry's (a line the door cannot read is shown as not read,
 * and is never sent).
 *
 * ONE CARD. The card is always the last message, and only that card's
 * buttons work: a tap on an older one is answered and its buttons removed.
 *
 * Session `catalogue_entry_flow`; callbacks `cen:`:
 *   tpl (the template) · submit · again · retry · cancel
 */

const crypto = require('crypto');
const sessionStore = require('../utils/sessionStore');
const mutex = require('../utils/asyncMutex');
const config = require('../config');
const logger = require('../utils/logger');
const dates = require('../utils/dates');
const { beginSubmit, endSubmit, rowsFor } = require('../utils/flowKit');
const { editOrSend, isNotModified } = require('../utils/telegramUI');
const { joinWithin } = require('../utils/textBudget');
const auth = require('../middlewares/auth');
const ce = require('../services/catalogueEntry');
const holdings = require('../services/catalogueHoldings');
const activityRegistry = require('../services/activityRegistry');
const fieldRoles = require('../services/fieldRoles');
const usersRepository = require('../repositories/usersRepository');
const departmentsRepo = require('../repositories/departmentsRepository');
const catalogStockRepo = require('../repositories/catalogStockRepository');
const catalogLedgerRepo = require('../repositories/catalogLedgerRepository');
const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const customersRepository = require('../repositories/customersRepository');
const inventoryRepository = require('../repositories/inventoryRepository');
const settingsRepository = require('../repositories/settingsRepository');

const SESSION_TYPE = 'catalogue_entry_flow';
const CODE = 'catalog_entry';
const TTL_MS = 30 * 60 * 1000;
/** An entry is at most 150 lines: a sheet larger than this is not one. */
const MAX_FILE_BYTES = 1024 * 1024;
/** What a sheet may hold once unpacked (a workbook is a zip of text). */
const MAX_UNPACKED_BYTES = 25 * 1024 * 1024;
const ACCEPTED_EXTS = new Set(['xlsx', 'csv']);
/** Rows of a sheet, from its first filled row to its last, before it is called too long. */
const READ_ROWS = 1000;
/** Columns of a sheet, from its first filled column, before it is called too wide (an entry uses six). */
const READ_COLS = 26;
/** Typed characters one entry may add up to (150 lines of a hundred, with room). */
const MAX_TEXT = 20000;
/** A guard against a flood only: the limits that matter are the 150 lines and the one card. */
const MAX_MESSAGES = 200;
/** What one message holds, less the room Markdown's own marks may take. */
const MESSAGE_ROOM = 3900;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** CAT-L1 L1 — the sheet staff fill: one row per place and design, how many came in. */
const TEMPLATE_HEADER = ['Place', 'Design', 'Big', 'Small'];

const { menuRow } = rowsFor('cen');
const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
/** A name drawn outside any bold or italic (services/catalogueEntry.md). */
const md = ce.md;

const NOT_OPEN = '📥 Catalogue Entry is not open to you. An admin can add it to your department.';
const NOT_CHECKED = 'It could not be checked just now whether Catalogue Entry is open to you.';
const NOT_READ_RECORDS = 'The catalogue records could not be read just now, so nothing is shown.';
const KEPT = 'What you sent is kept. Tap 🔄 Try again in a minute.';
const NOT_ADDED = '⚠️ With those lines the entry would be too long for one approval card, so they were not added.\nSubmit what is on the card, then send the rest as a new entry.';
const FULL = '⚠️ This entry takes no more lines: an earlier message would have made it too long for one approval card and was not added.\nSubmit what is on the card, then send the rest as a new entry.';
const FLOOD = '⚠️ That would make this entry too long, so it was not added. What is on the card is kept: submit it, then send the rest as a new entry.';
const BEING_SENT = '⏳ This entry is being sent. Nothing was added.';
const sheetNotice = (name) => `📎 This entry came from the sheet ${md(name)}, so typed lines are not added to it.\nCorrect the sheet and send it again, or tap ✏️ Send again to type the lines instead.`;

/* ── the session ──────────────────────────────────────────────────────── */

/**
 * `sid` names this opening of the door (a card that arrives after the door
 * was closed and opened again is not the new door's card). `rev` counts
 * every change of what the entry holds; `entryRev` is the `rev` the card at
 * the bottom was drawn from, `shownRev` the `rev` the last card of any kind
 * was drawn at. `okCount`: how many typed messages the last card that could
 * be SENT held. `full`: the entry takes no more typed lines.
 */
function newSession(chatId, messageId) {
  return {
    type: SESSION_TYPE, step: 'door', ttlMs: TTL_MS, sid: crypto.randomBytes(6).toString('hex'), chatId: String(chatId),
    flowMessageId: messageId || null, chunks: [], file: null, rev: 0, entry: null, entryRev: -1, shownRev: -1,
    sendable: false, okCount: 0, full: false,
  };
}

/** This flow's session (the opening `sid`, when one is named), or null. */
function mine(userId, sid) {
  const s = sessionStore.get(userId);
  return s && s.type === SESSION_TYPE && (!sid || s.sid === sid) ? s : null;
}

/** One thing at a time per person: a message, a file or a tap is finished before the next begins. */
const inTurn = (userId, fn) => mutex.runExclusive(`cen:${userId}`, fn);

/**
 * The message a door was closed ON, per person: the check card that became
 * the receipt, or the cancel notice. Taps wait their turn, so the second
 * tap of a double tap arrives after the door is closed and the card it was
 * made on has become that message. It is answered for what it is, and the
 * message keeps its own buttons (🔔 Remind approvers, 📋 Status, 🏠).
 * `strip`: the receipt could not be drawn on the tapped card and went out
 * as a message of its own, so the tapped card is still the old check card:
 * the answer is the same, and that card loses its buttons.
 * In memory, a few minutes: after that such a tap is an old card's tap.
 */
const CLOSED_ON_MS = 10 * 60 * 1000;
const closedOn = new Map();
function rememberClosedOn(userId, messageId, answer, { strip = false } = {}) {
  if (!messageId) return;
  const now = Date.now();
  for (const [k, v] of closedOn) if (now - v.at > CLOSED_ON_MS) closedOn.delete(k);
  closedOn.set(String(userId), { messageId: Number(messageId), answer, strip: !!strip, at: now });
}
/** What was remembered for the card a tap was made on, or null. */
function closedOnEntry(userId, messageId) {
  const c = closedOn.get(String(userId));
  return c && Date.now() - c.at <= CLOSED_ON_MS && Number(messageId) === c.messageId ? c : null;
}

/* ── who may use the door ─────────────────────────────────────────────── */

/**
 * Every admin; an active employee whose department lists the tile. A
 * marketer, a salesman or a customer never (their menu is their own, and a
 * catalogue with a marketer goes through 📋 Loan to Marketer).
 *
 * Three answers, because "the sheet did not answer" is not "no": a person
 * must never be told the door is closed to them, and lose what they typed,
 * over a read that failed.
 *
 * @param {string} userId
 * @returns {Promise<'yes'|'no'|'unknown'>}
 */
async function access(userId) {
  const id = String(userId);
  if (auth.isAdmin(id)) return 'yes';
  let user;
  try { user = await usersRepository.findByUserId(id); } catch (_) { return 'unknown'; }
  if (!user || !usersRepository.isActive(user)) return 'no';
  const role = norm(user.role);
  if (fieldRoles.isFieldRole(role) || role === 'customer') return 'no';
  const names = (Array.isArray(user.departments) && user.departments.length)
    ? user.departments
    : (user.department ? [user.department] : []);
  let unread = false;
  for (const name of names) {
    let dept;
    try { dept = await departmentsRepo.findByName(name); } catch (_) { unread = true; continue; }
    // The menu's own reading of a department's tiles (filterByCodes).
    if (dept && activityRegistry.filterByCodes(dept.allowed_activities).some((a) => a.code === CODE)) return 'yes';
  }
  return unread ? 'unknown' : 'no';
}

/** The door is not this person's: it closes, and they are told. */
async function shutOut(bot, chatId, userId, sid) {
  if (mine(userId, sid)) sessionStore.clear(userId, 'cancelled');
  try { await bot.sendMessage(chatId, NOT_OPEN, { reply_markup: { inline_keyboard: [menuRow()] } }); } catch (_) { /* nothing to add */ }
}

/* ── what the bot knows, read afresh for every card ───────────────────── */

async function placeNames({ all = false } = {}) {
  const places = await require('../services/locationService').allPlaces();
  const names = (places || []).map((p) => String((p && p.name) || '').trim()).filter(Boolean);
  return all ? names : require('../services/warehouseRegistry').pickable(names); // WH-R1 — a removed place is not offered
}

/**
 * Everything a line is checked against. STRICT: a sheet that cannot be read
 * throws, and the card says so. A card must never print "with us now 0" for
 * a number it failed to read, pass a customer line because the ledger was
 * not there to say the catalogue is already held, or let lines be loaded a
 * second time because the approvals could not be read (CAT-L1 L7).
 */
async function loadContext() {
  const stock = await catalogStockRepo.getAllStrict();
  const ledger = await catalogLedgerRepo.getAllStrict();
  const decided = await approvalQueueRepository.getResolved();
  const customers = await customersRepository.getAll();
  const inStock = await inventoryRepository.getDistinctDesigns();
  const seen = new Set();
  const designs = [];
  const take = (d) => {
    const name = String(d == null ? '' : d).trim();
    if (!name || seen.has(norm(name))) return;
    seen.add(norm(name));
    designs.push(name);
  };
  // A design that already has a catalogue comes first (its spelling wins).
  for (const r of stock) if (!holdings.isLeftover(r)) take(r.design);
  for (const r of inStock) take(r && r.design);
  // WH-R1 — lines are matched on every place; a removed one is refused by name.
  const reg = require('../services/warehouseRegistry');
  const allPlaces = await placeNames({ all: true });
  const removed = [...await reg.removedSet('lenient')];
  return {
    designs, places: reg.pickableIn(new Set(removed), allPlaces), allPlaces, removed, customers, stock,
    held: holdings.outstanding(ledger, decided), today: dates.todayInLagos(),
    decided, repeatDays: await repeatDays(),
  };
}

/** Settings CATALOG_ENTRY_REPEAT_DAYS (30; 0 = never). An unreadable Settings sheet answers the default: the check still runs. */
async function repeatDays() {
  const settings = await settingsRepository.getAll();
  return ce.repeatDaysOf(settings.CATALOG_ENTRY_REPEAT_DAYS);
}

/* ── the sheet ────────────────────────────────────────────────────────── */

/**
 * The bytes a workbook says it unpacks to, added up from the zip's own
 * directory. Not a proof (a crafted file can lie), only a cheap refusal of
 * the plain case before the whole file is unpacked in memory.
 */
function declaredUnpackedBytes(buffer) {
  let total = 0;
  for (let i = buffer.indexOf('PK\u0001\u0002', 0, 'latin1'); i !== -1 && i + 46 <= buffer.length; i = buffer.indexOf('PK\u0001\u0002', i + 46, 'latin1')) {
    total += buffer.readUInt32LE(i + 24);
  }
  return total;
}

/**
 * A CSV's bytes as text when they are UTF-8 (what Google Sheets and most
 * tools write, with or without a mark at the start), else null: the bytes
 * are then left to the reader's own guess (a CSV saved by an older Excel is
 * in the PC's own alphabet). Read byte by byte, a UTF-8 name such as
 * `Adébáyọ̀` came out garbled and was refused as an unknown customer.
 */
function utf8Text(buffer) {
  try {
    const str = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return str.charCodeAt(0) === 0xfeff ? str.slice(1) : str;
  } catch (_) {
    return null;
  }
}

/**
 * The first VISIBLE sheet of an uploaded file as rows of cells, each row
 * keeping the sheet's own row number. A CSV keeps every cell as the text it
 * is (a code such as 0746 or 10/11 is never turned into a number or a date).
 *
 * The rows are the ones that HOLD something: from the first filled cell to
 * the last. The area a sheet declares (borders or formatting down to row
 * 1,500) says nothing about how long the entry is. A sheet wider than 26
 * columns is refused, never cut: a column the reader does not see could be
 * the customers.
 *
 * @param {Buffer} buffer
 * @param {'xlsx'|'csv'} ext from the file's name
 * @returns {{ok: true, aoa: Array<Array<*>>, firstRow: number, date1904: boolean, csv: boolean}|{ok: false, error: string}}
 */
function readSheetFile(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { ok: false, error: 'The file is empty.' };
  const isZip = buffer.length > 4 && buffer.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004';
  if (ext === 'xlsx' && !isZip) return { ok: false, error: 'This file is not an Excel workbook. Save it as .xlsx or .csv and send it again.' };
  if (isZip && declaredUnpackedBytes(buffer) > MAX_UNPACKED_BYTES) return { ok: false, error: 'This workbook is too large. An entry is a short sheet: up to 150 rows.' };
  const XLSX = require('xlsx');
  const options = { raw: true, cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false };
  const asText = !isZip ? utf8Text(buffer) : null;
  let wb;
  try {
    wb = asText !== null ? XLSX.read(asText, { ...options, type: 'string' }) : XLSX.read(buffer, { ...options, type: 'buffer' });
  } catch (_) {
    return { ok: false, error: 'The file could not be opened. Save it again as .xlsx or .csv and send it.' };
  }
  const names = (wb && wb.SheetNames) || [];
  const meta = (wb && wb.Workbook && wb.Workbook.Sheets) || [];
  // A hidden first tab is not the sheet the person filled in.
  const shown = names.filter((n, i) => !(meta[i] && meta[i].Hidden));
  const name = shown[0] || names[0];
  const sheet = name && wb.Sheets && wb.Sheets[name];
  if (!sheet) return { ok: false, error: 'The first sheet of the file is empty.' };
  let top = Infinity;
  let bottom = -1;
  let left = Infinity;
  let right = -1;
  for (const key of Object.keys(sheet)) {
    if (key[0] === '!') continue;
    const cell = sheet[key];
    if (!cell || cell.v === undefined || cell.v === null || String(cell.v).trim() === '') continue;
    const at = XLSX.utils.decode_cell(key);
    if (at.r < top) top = at.r;
    if (at.r > bottom) bottom = at.r;
    if (at.c < left) left = at.c;
    if (at.c > right) right = at.c;
  }
  if (bottom < 0) return { ok: false, error: 'The first sheet of the file is empty.' };
  if (bottom - top + 1 > READ_ROWS) {
    return {
      ok: false,
      error: `The sheet holds something in row ${bottom + 1}, more than ${READ_ROWS} rows below its first filled row (row ${top + 1}). One entry takes up to ${ce.MAX_LINES} lines: clear what is far below the entries, or send it in parts.`,
    };
  }
  if (right - left + 1 > READ_COLS) {
    return {
      ok: false,
      error: `The sheet holds something in column ${XLSX.utils.encode_col(right)}. An entry uses six columns side by side: remove what is beyond them and send it again.`,
    };
  }
  const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true, range: { s: { r: top, c: left }, e: { r: bottom, c: right } } });
  return {
    ok: true, aoa, firstRow: top + 1,
    // A workbook that counts its days from 1904 (an older Mac Excel): its day numbers are 1,462 behind.
    date1904: !!(wb.Workbook && wb.Workbook.WBProps && wb.Workbook.WBProps.date1904),
    csv: !isZip,
  };
}

/**
 * The sheet 📄 sends (CAT-L1 L1): the first sheet holds the four column
 * names and nothing else (an example row left in would be read as an
 * entry); the second says how to fill it, with the places as the bot knows
 * them.
 * @param {string[]} places
 * @returns {Buffer}
 */
function buildTemplate(places) {
  const XLSX = require('xlsx');
  const wb = XLSX.utils.book_new();
  const entries = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADER]);
  entries['!cols'] = [18, 14, 8, 8].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, entries, 'Entries');
  const how = XLSX.utils.aoa_to_sheet([
    ['How to fill the sheet "Entries"'],
    [''],
    ['Write the catalogues that came in: one row per place and design.'],
    ['Keep the first row (the column names) exactly as it is.'],
    ['Place', (places || []).length ? `one of: ${places.join(', ')}` : 'an office, store or warehouse'],
    ['Design', 'a design number from the stock sheet'],
    ['Big', 'how many Big catalogues came in (empty or 0: none)'],
    ['Small', 'how many Small catalogues came in (empty or 0: none)'],
    [''],
    ['The sheet ADDS to the catalogues with us. It never replaces a number.'],
    ['Once an admin approves it, the sheet is one load, named by the day it is approved.'],
    ['Write each place and design on one row only. A row with no Big and no Small is not read.'],
    ['If a row cannot be read, nothing is sent: correct the sheet and send it again.'],
    ['Customers are not written on this sheet.'],
    ['Nothing is saved until an admin approves.'],
    [''],
    ['Example (do not type it into this sheet):'],
    [...TEMPLATE_HEADER],
    [(places || [])[0] || 'Place', '77019', 3, 2],
  ]);
  how['!cols'] = [18, 60, 8, 8].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, how, 'How to fill');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/**
 * A file's name as the cards show it: one line, and a long one cut in the
 * middle so that what it ends in is still there. Cut by whole characters
 * (an emoji cut in half makes Telegram refuse the whole card).
 */
function nameShown(fileName) {
  const whole = Array.from(String(fileName || 'sheet').replace(/\s+/g, ' ').trim());
  return whole.length <= 80 ? whole.join('') : `${whole.slice(0, 60).join('')}…${whole.slice(-19).join('')}`;
}

/* ── the cards ────────────────────────────────────────────────────────── */

const doorRows = () => [
  [{ text: '📄 Get the sheet template', callback_data: 'cen:tpl' }],
  [{ text: '❌ Cancel', callback_data: 'cen:cancel' }],
];
const againRow = () => [
  { text: '✏️ Send again', callback_data: 'cen:again' },
  { text: '❌ Cancel', callback_data: 'cen:cancel' },
];

function doorText(places, design) {
  const place = (places || [])[0] || 'IDUMOTA';
  const d = design || '77019';
  const lines = [
    '📥 *Catalogue entry*',
    '',
    'Send the catalogues that came in, one line each:',
    '`design, size, place, quantity`',
    '',
    'A catalogue a customer already holds? Add the name and the day it was given.',
    '',
    `\`${d}, Big, ${place}, 3\``,
    `\`${d}, Big, ${place}, 2, Customer name, 15-Jul-2026\``,
    '',
    'Or send a sheet (.xlsx or .csv) with the columns Place, Design, Big, Small. 📄 gives you one.',
    'What comes in is added as a new load. Nothing is replaced.',
  ];
  if ((places || []).length) lines.push(`Places: ${joinWithin(places.map(md), 600, ' · ')}`);
  return lines.join('\n');
}

/** A value shown inside `code` marks: the marks themselves cannot be part of it. */
const inCode = (v) => String(v == null ? '' : v).replace(/`/g, "'");

/** A card's text with its Markdown marks taken off (what is shown when Telegram refuses the marks). */
function plainOf(text) {
  // An escaped mark (\_) is the character itself; a bare mark is formatting and goes.
  return String(text).replace(/\\([_*`[\]])|[*_`]/g, (m, escaped) => escaped || '');
}

async function stripButtons(bot, chatId, messageId) {
  if (!messageId) return;
  try { await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }); } catch (_) { /* gone already */ }
}

/** Take a card down; when Telegram no longer lets it be deleted, at least its buttons go. */
async function takeDown(bot, chatId, messageId) {
  if (!messageId) return;
  try { await bot.deleteMessage(chatId, messageId); } catch (_) { await stripButtons(bot, chatId, messageId); }
}

/**
 * Put the flow's ONE card on screen, for the opening `sid` of the door.
 *
 *  - in place (a tap): the anchored message is edited;
 *  - `below` (the person typed or sent a file): a NEW message under theirs,
 *    and the card above it comes down. Sent first, removed second: there is
 *    never a moment with no card on screen.
 *
 * A card Telegram refuses for its marks is sent again as plain text: what
 * was read must always reach the screen.
 *
 * @returns {Promise<number|null>} the card's message id; null when the door
 *   was closed (or opened anew) while the card was on its way: that card is
 *   taken down again, and the card it would have replaced is left alone
 */
async function put(bot, chatId, userId, sid, text, rows, { below = false } = {}) {
  const session = mine(userId, sid);
  if (!session) return null;
  const old = session.flowMessageId || null;
  const markup = { inline_keyboard: rows };
  if (old && !below) {
    try {
      await bot.editMessageText(text, { chat_id: chatId, message_id: old, parse_mode: 'Markdown', reply_markup: markup });
      return old;
    } catch (e) {
      if (isNotModified(e)) return old;
      /* gone, or refused: a fresh message below */
    }
  }
  let sent;
  try {
    sent = await bot.sendMessage(chatId, text, { parse_mode: 'Markdown', reply_markup: markup });
  } catch (e) {
    logger.warn(`catalogueEntryFlow: a card was refused as Markdown and sent plain: ${e.message}`);
    sent = await bot.sendMessage(chatId, plainOf(text), { reply_markup: markup });
  }
  const mid = (sent && sent.message_id) || null;
  const now = mine(userId, sid);
  if (!now) {
    await takeDown(bot, chatId, mid);
    return null;
  }
  if (mid) { now.flowMessageId = mid; sessionStore.set(userId, now); }
  if (old && mid && old !== mid) await takeDown(bot, chatId, old);
  return mid;
}

async function showDoor(bot, chatId, userId, sid, opts = {}) {
  const before = mine(userId, sid);
  if (!before) return;
  // What the entry held when this card was begun. A line that arrives while
  // the card is on its way is NOT shown by it: its own turn draws its card.
  const rev = before.rev;
  let places = [];
  let design = '';
  try { places = await placeNames(); } catch (_) { /* the card stands without the places line */ }
  try {
    const stock = await catalogStockRepo.getAll();
    const first = (stock || []).find((r) => !holdings.isLeftover(r));
    design = first ? first.design : '';
  } catch (_) { /* a made-up example stands in */ }
  const text = doorText(places.map(inCode), inCode(design));
  const mid = await put(bot, chatId, userId, sid, opts.notice ? `${opts.notice}\n\n${text}` : text, doorRows(), { below: !!opts.below });
  const s = mine(userId, sid);
  if (s && mid) { s.step = 'door'; s.entry = null; s.shownRev = rev; sessionStore.set(userId, s); }
}

/**
 * The card for "this cannot be done just now": nothing of the entry is
 * shown, what was sent is kept, and 🔄 Try again reads it again.
 * @param {{below?: boolean, notice?: string, kept?: string}} [opts]
 */
async function keptCard(bot, chatId, userId, sid, reason, opts = {}) {
  const session = mine(userId, sid);
  if (!session) return;
  const rev = session.rev;
  session.entry = null;
  sessionStore.set(userId, session);
  const head = opts.notice ? `${opts.notice}\n\n` : '';
  const mid = await put(bot, chatId, userId, sid,
    `${head}📥 *Catalogue entry*\n\n⚠️ ${reason}\n${opts.kept || KEPT}`,
    [[{ text: '🔄 Try again', callback_data: 'cen:retry' }], againRow()], { below: !!opts.below });
  const s = mine(userId, sid);
  if (s && mid) { s.shownRev = rev; sessionStore.set(userId, s); }
}

/** The typed messages of the entry, in the order they were sent. */
function typedMessages(session) {
  return (session.chunks || []).slice().sort((a, b) => a.id - b.id).map((c) => c.text);
}
function typedLength(session) {
  return (session.chunks || []).reduce((n, c) => n + c.text.length + 1, 0);
}

/** Too long to be sent: more than 150 lines, or more than one approval card holds. */
const tooLong = (entry) => !!entry.tooMany || (ce.hasLines(entry) && !ce.fits(entry));

/**
 * Read what the session holds against the sheets as they are now and draw
 * the card. The entry is kept on the session only once its card is on
 * screen: it is what ✅ Submit on that card sends.
 *
 * A card that can be sent is never spoiled by what was sent after it: typed
 * messages that would make it too long are taken out again, the card is
 * drawn as it was, and the entry takes no more lines.
 *
 * @param {{below?: boolean, notice?: string}} [opts] `below`: under the
 *   person's last message (they typed or sent a file); else in place.
 */
async function refresh(bot, chatId, userId, sid, opts = {}) {
  let ctx;
  try { ctx = await loadContext(); } catch (e) {
    logger.warn(`catalogueEntryFlow: the records could not be read for ${userId}: ${e.message}`);
    await keptCard(bot, chatId, userId, sid, NOT_READ_RECORDS, { below: opts.below, notice: opts.notice });
    return;
  }
  const session = mine(userId, sid);
  if (!session) return;
  const readNow = () => ce.read(session.file
    ? ce.rowsFromSheet(session.file.aoa, { firstRow: session.file.firstRow, date1904: session.file.date1904, csv: session.file.csv })
    : ce.rowsFromMessages(typedMessages(session)), ctx);
  let notice = opts.notice || '';
  let entry = readNow();
  if (!session.file && session.okCount > 0 && session.okCount < (session.chunks || []).length && tooLong(entry)) {
    session.chunks = session.chunks.slice(0, session.okCount);
    session.rev += 1;
    session.full = true;
    entry = readNow();
    notice = NOT_ADDED;
  } else if (!notice && session.full) notice = FULL;
  const rev = session.rev;
  const held = (session.chunks || []).length;
  session.entry = null; // no card shows this yet
  sessionStore.set(userId, session);

  const sendable = ce.sendable(entry);
  const head = notice ? `${notice}\n\n` : '';
  let foot = '_More lines you send are added. ✏️ Send again starts over._';
  if (session.file) foot = `📎 ${md(session.file.name)}\n_Send the corrected sheet to replace it._`;
  else if (session.full) foot = '_✏️ Send again starts over._';
  const rows = [];
  if (sendable) rows.push([{ text: '✅ Submit for approval', callback_data: 'cen:submit' }]);
  rows.push(againRow());
  // The notice above the card and the lines below it share the one message with it.
  const room = MESSAGE_ROOM - head.length - foot.length - 2;
  const mid = await put(bot, chatId, userId, sid, `${head}${ce.checkCard(entry, room)}\n\n${foot}`, rows, { below: !!opts.below });
  const s = mine(userId, sid);
  if (!s || !mid) return;
  s.entry = entry;
  s.entryRev = rev;
  s.shownRev = rev;
  s.sendable = sendable;
  s.okCount = !s.file && sendable ? held : 0;
  s.step = 'check';
  sessionStore.set(userId, s);
}

/* ── entry ────────────────────────────────────────────────────────────── */

async function start(bot, chatId, userId, messageId = null) {
  const id = String(userId);
  const answer = (text) => editOrSend(bot, chatId, messageId, text, { reply_markup: { inline_keyboard: [menuRow()] } });
  try {
    // A person's own chat with the bot has their own id: the door opens nowhere else.
    if (String(chatId) !== id) { await answer('📥 Catalogue Entry opens in your own chat with the bot.'); return; }
    await inTurn(id, async () => {
      const a = await access(id);
      if (a !== 'yes') { await answer(a === 'no' ? NOT_OPEN : `⚠️ ${NOT_CHECKED} Try again in a minute.`); return; }
      // An earlier card of this door keeps no working buttons.
      const before = mine(id);
      if (before && before.flowMessageId && Number(before.flowMessageId) !== Number(messageId)) {
        await stripButtons(bot, chatId, before.flowMessageId);
      }
      const session = newSession(chatId, messageId);
      sessionStore.set(id, session);
      // The door may be drawn on the very message the last one was closed on (receipt → menu → tile).
      closedOn.delete(id);
      await showDoor(bot, chatId, id, session.sid);
    });
  } catch (e) {
    logger.error(`catalogueEntryFlow.start failed for ${id}: ${e && e.message}`);
  }
}

/* ── typed lines ──────────────────────────────────────────────────────── */

async function say(bot, chatId, text, rows) {
  try { await bot.sendMessage(chatId, text, rows ? { reply_markup: { inline_keyboard: rows } } : undefined); } catch (_) { /* nothing more to say */ }
}

/** A step that broke: said once, in plain words; the entry is kept for another try. */
async function failed(bot, chatId, userId, where, e) {
  logger.error(`catalogueEntryFlow.${where} failed for ${userId}: ${e && e.message}`);
  await say(bot, chatId, '⚠️ That could not be read just now. Nothing was sent or saved. Send it again, or open 📥 Catalogue Entry again.', [menuRow()]);
}

/**
 * A typed message while the door is open. Returns true when it was taken:
 * every message in the door's own chat.
 */
async function handleText(bot, msg) {
  const userId = String(msg.from.id);
  const chatId = msg.chat.id;
  const live = mine(userId);
  if (!live) return false;
  if (String(chatId) !== String(live.chatId)) return false; // a group, another chat: not the entry
  const text = String(msg.text || '');
  if (!text.trim()) return true;
  const sid = live.sid;
  if (live._submitting) { await say(bot, chatId, BEING_SENT); return true; }
  const word = text.trim().toLowerCase().replace(/^\/+/, '').replace(/[.!]+$/, '');
  const leaving = word === 'cancel';

  // The lines join the entry NOW, before their turn: Telegram cuts a long
  // text into several messages, and each part must be in the entry by the
  // time the first one is read. One card is drawn for all of them.
  let refusal = '';
  let mark = null;
  if (leaving) { /* nothing joins */ } else if (live.file) refusal = sheetNotice(live.file.name);
  else if (live.full) refusal = FULL;
  else if ((live.chunks || []).length >= MAX_MESSAGES || typedLength(live) + text.length > MAX_TEXT) {
    refusal = FLOOD;
    live.full = true;
    sessionStore.set(userId, live);
  } else {
    live.chunks = live.chunks || [];
    // Its own mark: a message whose lines are taken out again before its turn (a sheet replaced them, the entry was started again) is told so.
    mark = crypto.randomBytes(4).toString('hex');
    live.chunks.push({ id: Number(msg.message_id) || (live.chunks.length + 1), mark, text });
    live.rev += 1;
    sessionStore.set(userId, live);
  }

  await inTurn(userId, async () => {
    const session = mine(userId, sid);
    if (!session) {
      // Its turn came after ✅ Submit or ❌ Cancel; or after the tile was tapped again, and a new entry is open.
      if (!leaving) {
        await say(bot, chatId, mine(userId)
          ? '📥 Those lines arrived just as the catalogue entry was opened again. Nothing was added: send them again.'
          : '📥 Those lines arrived after the catalogue entry was closed. Nothing was added.');
      }
      return;
    }
    if (leaving) { await cancel(bot, chatId, userId, sid, true); return; }
    const a = await access(userId);
    if (a === 'no') { await shutOut(bot, chatId, userId, sid); return; }
    if (a === 'unknown') { await keptCard(bot, chatId, userId, sid, NOT_CHECKED, { below: true }); return; }
    const now = mine(userId, sid);
    if (!now) return;
    if (mark && !(now.chunks || []).some((c) => c.mark === mark)) {
      // This message's lines are no longer in the entry.
      if (now.file) refusal = sheetNotice(now.file.name);
      else if (now.full) return; // said on the card already, by the message that came with it
      else refusal = 'ℹ️ The lines you sent just before were not added: the entry was started again.';
    } else if (!refusal && now.shownRev === now.rev) {
      return; // an earlier part of the same text already drew a card with these lines in it
    }
    if (now.step === 'door' && !now.file && !(now.chunks || []).length) { await showDoor(bot, chatId, userId, sid, { below: true, notice: refusal }); return; }
    await refresh(bot, chatId, userId, sid, { below: true, notice: refusal });
  }).catch((e) => failed(bot, chatId, userId, 'handleText', e));
  return true;
}

/* ── a file ───────────────────────────────────────────────────────────── */

/**
 * A document or a photo sent while the door is open. Returns true when it
 * was taken (always, in the door's own chat, while this flow's session is live).
 */
async function handleFile(bot, msg) {
  const userId = String(msg.from.id);
  const chatId = msg.chat.id;
  const live = mine(userId);
  if (!live) return false;
  if (String(chatId) !== String(live.chatId)) return false;
  const sid = live.sid;
  if (live._submitting) { await say(bot, chatId, BEING_SENT); return true; }

  await inTurn(userId, async () => {
    if (!mine(userId, sid)) {
      // A tap that was ahead of it closed the door meanwhile (✅ Submit, ❌ Cancel), or opened it anew (the tile).
      await say(bot, chatId, mine(userId)
        ? '📎 What you sent arrived just as the catalogue entry was opened again. Nothing was added: send it again.'
        : '📎 What you sent arrived after the catalogue entry was closed. Nothing was added: open 📥 Catalogue Entry and send it again.');
      return;
    }
    const a = await access(userId);
    if (a === 'no') { await shutOut(bot, chatId, userId, sid); return; }
    if (a === 'unknown') {
      await keptCard(bot, chatId, userId, sid, NOT_CHECKED, {
        below: true, kept: 'What you just sent was not read: send it again in a minute. What was here before is kept.',
      });
      return;
    }
    // The card comes back under the file, with why it was not read on top.
    const again = (notice) => {
      const s = mine(userId, sid);
      if (!s) return null;
      return s.file || (s.chunks || []).length
        ? refresh(bot, chatId, userId, sid, { below: true, notice })
        : showDoor(bot, chatId, userId, sid, { below: true, notice });
    };

    const doc = msg.document;
    if (!doc) { await again('🖼 A photo cannot be read. Send the sheet as a file (.xlsx or .csv), or type the lines.'); return; }
    const fullName = String(doc.file_name || 'sheet').replace(/\s+/g, ' ').trim();
    // The kind of file is read from the whole name; a long name is shown cut in the middle.
    const ext = (fullName.includes('.') ? fullName.split('.').pop() : '').toLowerCase();
    const fileName = nameShown(fullName);
    if (!ACCEPTED_EXTS.has(ext)) {
      await again(`📎 ${md(fileName)} was not read: only .xlsx and .csv sheets are.${ext === 'xls' ? ' Save it as .xlsx and send it again.' : ''}`);
      return;
    }
    const tooBig = `📎 ${md(fileName)} was not read: it is larger than 1 MB. An entry is a short sheet, up to 150 rows.`;
    if (Number(doc.file_size) > MAX_FILE_BYTES) { await again(tooBig); return; }
    let buffer;
    try {
      // Through the module, so a test can hand the bytes over.
      buffer = (await require('../utils/telegramFiles').downloadTelegramFile(bot, doc.file_id)).buffer;
    } catch (e) {
      logger.warn(`catalogueEntryFlow: download failed for ${userId}: ${e.message}`);
      await again(`📎 ${md(fileName)} could not be fetched from Telegram. Send it again.`);
      return;
    }
    if (!Buffer.isBuffer(buffer) || buffer.length > MAX_FILE_BYTES) { await again(tooBig); return; }
    const sheet = readSheetFile(buffer, ext);
    if (!sheet.ok) { await again(`📎 ${md(fileName)} was not read. ${md(sheet.error)}`); return; }
    const s = mine(userId, sid);
    if (!s) return;
    // A sheet replaces whatever the entry held.
    // The file's id rides the request: the admin can open the very sheet (CAT-L1 §2).
    s.file = { name: fileName, fileId: String(doc.file_id || ''), aoa: sheet.aoa, firstRow: sheet.firstRow, date1904: sheet.date1904, csv: sheet.csv };
    s.chunks = [];
    s.rev += 1;
    s.full = false;
    s.okCount = 0;
    s.entry = null;
    sessionStore.set(userId, s);
    await refresh(bot, chatId, userId, sid, { below: true });
  }).catch((e) => failed(bot, chatId, userId, 'handleFile', e));
  return true;
}

/* ── submit ───────────────────────────────────────────────────────────── */

/** This opening's session while it is being sent, or null when the person has moved on to something else. */
function sending(userId, sid) {
  const s = mine(userId, sid);
  return s && s._submitting ? s : null;
}

async function submit(bot, chatId, userId, sid) {
  const session = mine(userId, sid);
  if (!session || !session.entry) return;
  if (!ce.sendable(session.entry)) { await refresh(bot, chatId, userId, sid); return; }
  if (!beginSubmit(session, userId)) return;
  const entry = session.entry;
  const cardId = session.flowMessageId;
  const fromFile = session.file ? session.file.name : '';
  const fileId = session.file ? session.file.fileId : '';
  const approvalCards = require('../services/approvalCards');
  // Back to the card with a notice, when the card is still this opening's.
  const backToCard = async (notice) => {
    const s = sending(userId, sid);
    if (!s) { await say(bot, chatId, plainOf(notice), [menuRow()]); return; }
    endSubmit(s, userId);
    await refresh(bot, chatId, userId, sid, { notice });
  };

  // CAT-L1 L7 — the same lines loaded already? Asked again at the tap, on a
  // fresh read: an approval may have landed since the card was drawn. When
  // the approvals cannot be read, nothing is sent just now (fail closed).
  let earlier;
  try {
    const decided = await approvalQueueRepository.getResolved();
    earlier = ce.loadedBefore(ce.entryHash(entry), decided, { days: await repeatDays(), legacy: ce.legacyHash(entry) });
  } catch (e) {
    logger.warn(`catalogueEntryFlow: the approvals could not be read for ${userId}: ${e.message}`);
    await backToCard('⚠️ The approvals could not be read just now, so it could not be checked whether these lines were already loaded. Nothing was sent. Tap ✅ Submit for approval again in a minute.');
    return;
  }
  if (earlier) {
    // The card drawn under this notice names the load (its own read finds the same approval).
    await backToCard('⚠️ Nothing was sent.');
    return;
  }

  let raised;
  let aj;
  try {
    aj = ce.toActionJSON(entry, { userId, source: fromFile ? 'sheet' : 'typed', fileName: fromFile, fileId, date: dates.todayInLagos() });
    raised = await require('../services/approvalGate').raise({
      requestId: require('../utils/idGenerator').requestId(), fresh: true, bot,
      userId, actionJSON: aj, riskReason: 'Catalogue entry requires approval',
      auditMeta: { lines: aj.inbound.length + aj.holdings.length, source: aj.source },
    });
  } catch (e) {
    logger.error(`catalogueEntryFlow.submit failed for ${userId}: ${e.message}`);
    await backToCard('⚠️ The entry could not be sent. Nothing was saved. Tap ✅ Submit for approval again.');
    return;
  }
  if (!raised.ok) {
    // The same lines are already waiting: a second request would only be refused later.
    const twin = raised.twin || {};
    let by = '';
    if (twin.raisedBy && String(twin.raisedBy) !== userId) {
      try { by = `, sent by ${md(await approvalCards.resolveUserLabel(twin.raisedBy, bot))}`; } catch (_) { /* unnamed */ }
    }
    await backToCard(`⚠️ The same entry is already waiting for approval (${approvalCards.shortRequestRef(twin.requestId)}${by}). Nothing was sent.`);
    return;
  }

  // From here the request IS on the queue: whatever fails next, the person
  // is never told that nothing was sent, and never offered to send it again.
  const requestId = raised.requestId;
  const lines = [];
  if (raised.created) {
    let reached = null;
    try {
      const label = await approvalCards.resolveUserLabel(userId, bot);
      reached = await require('../events/approvalEvents').notifyAdminsApprovalRequest(
        bot, requestId, label, ce.approvalSummary(aj), 'Catalogue entry requires approval', userId);
    } catch (e) {
      logger.error(`catalogueEntryFlow: ${requestId} is queued, the admins were not messaged: ${e.message}`);
    }
    if (fromFile && fileId) await sendSheetToAdmins(bot, userId, requestId, fromFile, fileId);
    lines.push(
      '📥 *Catalogue entry* · sent for approval',
      `${approvalCards.shortRequestRef(requestId)} · ${ce.detail(aj)}`,
      '',
      auth.isAdmin(userId) ? 'Another admin approves it. Nothing is saved before that.' : 'One admin approves it. Nothing is saved before that.');
    if (!reached || (typeof reached.sent === 'number' && reached.sent === 0)) {
      lines.push('', '_No admin could be messaged just now. The request is waiting in 🛂 Approvals._');
    }
  } else {
    // The same person sent the same lines a moment ago: that request stands, no second one is raised.
    lines.push(
      '📥 *Catalogue entry* · already sent',
      `${approvalCards.shortRequestRef(requestId)} · ${ce.detail(aj)}`,
      '',
      'You sent these same lines a moment ago. That request is waiting for approval; no second one was raised.');
  }
  // Only this opening of the door is closed: the person may have gone on to something else meanwhile.
  if (sending(userId, sid)) sessionStore.clear(userId);
  const text = lines.join('\n');
  const markup = { inline_keyboard: [
    [{ text: '🔔 Remind approvers', callback_data: `apg:nudge:${requestId}` }, { text: '📋 Status', callback_data: `apg:st:${requestId}` }],
    menuRow(),
  ] };
  // Is the tapped card the receipt now? Then a second tap on it must not take
  // its buttons away. If the receipt went out as a message of its own, the
  // tapped card is still the check card: a second tap on it is told the same,
  // and that card loses its buttons.
  let onCard = false;
  try {
    const shown = await editOrSend(bot, chatId, cardId, text, { parse_mode: 'Markdown', reply_markup: markup });
    onCard = !!(shown && typeof shown === 'object' && Number(shown.message_id) === Number(cardId));
  } catch (e) {
    logger.warn(`catalogueEntryFlow: the receipt of ${requestId} was refused as drawn: ${e.message}`);
    try { await bot.sendMessage(chatId, plainOf(text), { reply_markup: markup }); } catch (e2) {
      logger.error(`catalogueEntryFlow: the receipt of ${requestId} could not be shown: ${e2.message}`);
    }
  }
  rememberClosedOn(userId, cardId, `Already sent for approval (${approvalCards.shortRequestRef(requestId)}).`, { strip: !onCard });
}

/**
 * CAT-L1 — an entry sent as a SHEET: the very file follows the request to
 * every admin (Railway ADMIN_IDS) but the sender. Best effort: a send that
 * fails is logged and never fails the Submit (the inbox chip still opens it).
 */
async function sendSheetToAdmins(bot, userId, requestId, fileName, fileId) {
  const approvalCards = require('../services/approvalCards');
  const caption = `📄 ${approvalCards.shortRequestRef(requestId)} · ${Array.from(String(fileName)).slice(0, 80).join('')}`;
  const ids = [...new Set(((config.access && config.access.adminIds) || []).map(String))].filter((id) => id !== String(userId));
  for (const id of ids) {
    try {
      await bot.sendDocument(id, fileId, { caption });
    } catch (e) {
      logger.warn(`catalogueEntryFlow: the sheet of ${requestId} did not reach admin ${id}: ${e && e.message}`);
    }
  }
}

/* ── the other taps ───────────────────────────────────────────────────── */

async function cancel(bot, chatId, userId, sid, below = false) {
  const session = mine(userId, sid);
  if (!session) return;
  const mid = session.flowMessageId;
  sessionStore.clear(userId, 'cancelled');
  const text = '❌ Catalogue entry cancelled. Nothing was sent.';
  const opts = { reply_markup: { inline_keyboard: [menuRow()] } };
  try {
    if (below && mid) {
      // Typed "cancel": the answer goes under it, and the card above comes down.
      await bot.sendMessage(chatId, text, opts);
      await takeDown(bot, chatId, mid);
      return;
    }
    const shown = await editOrSend(bot, chatId, mid, text, opts);
    const onCard = !!(shown && typeof shown === 'object' && Number(shown.message_id) === Number(mid));
    rememberClosedOn(userId, mid, 'Already cancelled. Nothing was sent.', { strip: !onCard });
  } catch (e) {
    // The door IS closed; only the answer did not get through.
    logger.warn(`catalogueEntryFlow: the cancel answer for ${userId} was not shown: ${e && e.message}`);
  }
}

async function sendTemplate(bot, chatId) {
  let places = [];
  try { places = await placeNames(); } catch (_) { /* the sheet stands without them */ }
  await bot.sendDocument(chatId, buildTemplate(places), {
    caption: '📄 Catalogue entry sheet. In the sheet "Entries" write one row per place and design: how many Big and Small came in. Keep its first row, and send the file back here.',
  }, { filename: 'catalogue-entry.xlsx', contentType: XLSX_MIME });
}

async function handleCallback(bot, query) {
  const data = String(query.data || '');
  if (!data.startsWith('cen:')) return false;
  const userId = String(query.from.id);
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const tapped = query.message && query.message.message_id;
  const op = data.slice('cen:'.length);
  let answered = false;
  const answer = async (text, alert = false) => {
    if (answered) return;
    answered = true;
    try { await bot.answerCallbackQuery(query.id, text ? { text, ...(alert ? { show_alert: true } : {}) } : undefined); } catch (_) { /* ignore */ }
  };
  try {
    await inTurn(userId, async () => {
      const session = mine(userId);
      if (!session || String(session.chatId) !== String(chatId)) {
        // A second tap on the card the door was just closed on (a double tap of ✅ Submit, a tap while it was being sent).
        const was = !session ? closedOnEntry(userId, tapped) : null;
        if (was) {
          await answer(was.answer);
          if (was.strip) await stripButtons(bot, chatId, tapped); // the receipt is another message: this one is the old card
          return;
        }
        await answer('That catalogue entry is closed. Open 📥 Catalogue Entry again.');
        await stripButtons(bot, chatId, tapped);
        return;
      }
      // Only the card at the bottom is the entry: an older card must not send or cancel it.
      if (session.flowMessageId && tapped && Number(tapped) !== Number(session.flowMessageId)) {
        await answer('That card is an older one. Use the card at the bottom.');
        await stripButtons(bot, chatId, tapped);
        return;
      }
      const sid = session.sid;
      // Leaving needs no permission, and no sheet to answer.
      if (op === 'cancel') { await answer(); await cancel(bot, chatId, userId, sid); return; }
      const a = await access(userId);
      if (a === 'no') { await answer(); await shutOut(bot, chatId, userId, sid); return; }
      if (a === 'unknown') { await answer(`${NOT_CHECKED} Nothing was lost: tap again in a minute.`, true); return; }
      const now = mine(userId, sid);
      if (!now) { await answer(); return; }
      if (op === 'submit') {
        // The entry is what THIS card shows. Lines that arrived since wait for their own card.
        if (!now.entry || now.entryRev !== now.rev) {
          // Lines came in that this card does not show (their own card is on
          // its way, or its turn broke). The card is brought up to date here,
          // so ✅ Submit can never stay dead; nothing is sent by this tap.
          await answer(now.entry
            ? 'More came in after this card was drawn. It is updated now: check it, then tap ✅ Submit again.'
            : 'This card was not ready to send. It is updated now: check it, then tap ✅ Submit again.', true);
          // Below: what the card did not show was typed after it, and the card is always the last message.
          await refresh(bot, chatId, userId, sid, { below: true });
          return;
        }
        await answer();
        await submit(bot, chatId, userId, sid);
        return;
      }
      await answer();
      if (op === 'tpl') { await sendTemplate(bot, chatId); return; }
      if (op === 'retry') {
        if (!now.file && !(now.chunks || []).length) await showDoor(bot, chatId, userId, sid);
        else await refresh(bot, chatId, userId, sid);
        return;
      }
      if (op === 'again') {
        now.chunks = []; now.file = null; now.rev += 1; now.entry = null; now.sendable = false; now.okCount = 0; now.full = false; now.step = 'door';
        sessionStore.set(userId, now);
        await showDoor(bot, chatId, userId, sid);
      }
    });
  } catch (e) {
    logger.error(`catalogueEntryFlow.handleCallback ${data} failed for ${userId}: ${e.message}`);
    await answer();
    await say(bot, chatId, '⚠️ Something went wrong with that tap. Open 📥 Catalogue Entry again.', [menuRow()]);
  }
  return true;
}

module.exports = {
  SESSION_TYPE, CODE,
  start, handleCallback, handleText, handleFile,
  _internals: { access, loadContext, readSheetFile, buildTemplate, doorText, declaredUnpackedBytes, plainOf, nameShown, utf8Text, closedOn },
};
