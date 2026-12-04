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
 *   - a sheet (.xlsx or .csv) with the same columns; 📄 sends a ready file.
 * The card shows what was read, and what was not and why. ✅ Submit raises
 * ONE request (`catalog_entry`), one admin approves, and only then is
 * anything saved (services/catalogueEntryApply).
 *
 * The rules of a line live in services/catalogueEntry (pure). This file is
 * the session, the messages, the file, and the request.
 *
 * WHO: every admin, and an active employee whose department lists the tile
 * `catalog_entry`. Checked at the tile, at every tap, at every typed line
 * and at every file (the menu only hides a tile; it does not guard it). A
 * check that cannot be made (a sheet did not answer) is not a "no": the
 * entry is kept and the person is asked to try again.
 *
 * WHERE: the person's own chat with the bot, the one the door was opened
 * in. What they write in a group while the door is open is not the entry.
 *
 * TYPED LINES ADD UP. Telegram cuts a long message into several, so the
 * lines of every message sent while the card is open belong to one entry,
 * in the order they were sent. A message that would make the entry too long
 * is not added; what is on the card stays. A sheet REPLACES whatever was
 * there. Lines typed onto a sheet's card are not mixed in. ✏️ Send again
 * starts over. While the door is open every typed line is the entry's (a
 * line the door cannot read is shown as not read, and is never sent).
 *
 * ONE CARD. The card is always the last message, and only that card's
 * buttons work: a tap on an older one is answered and its buttons removed.
 *
 * Session `catalogue_entry_flow`; callbacks `cen:`:
 *   tpl (the template) · submit · again · retry · cancel
 */

const sessionStore = require('../utils/sessionStore');
const mutex = require('../utils/asyncMutex');
const logger = require('../utils/logger');
const dates = require('../utils/dates');
const { mdEscape, beginSubmit, endSubmit, rowsFor } = require('../utils/flowKit');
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
const READ_COLS = 26;
/** Typed characters one entry may add up to (150 lines of a hundred, with room). */
const MAX_TEXT = 20000;
/** A guard against a flood only: the limits that matter are the 150 lines and the one card. */
const MAX_MESSAGES = 200;
/** What one message holds, less the room Markdown's own marks may take. */
const MESSAGE_ROOM = 3900;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TEMPLATE_HEADER = ['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'];

const { menuRow } = rowsFor('cen');
const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();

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

const NOT_OPEN = '📥 Catalogue Entry is not open to you. An admin can add it to your department.';
const NOT_CHECKED = '⚠️ It could not be checked just now whether Catalogue Entry is open to you. Nothing was lost: try again in a minute.';

/**
 * May this person go on? `no` closes the door; `unknown` keeps everything
 * and says so. Returns true only for `yes`.
 */
async function allowed(bot, chatId, userId) {
  const a = await access(userId);
  if (a === 'yes') return true;
  if (a === 'no') {
    const s = sessionStore.get(userId);
    if (s && s.type === SESSION_TYPE) sessionStore.clear(userId, 'cancelled');
  }
  try {
    await bot.sendMessage(chatId, a === 'no' ? NOT_OPEN : NOT_CHECKED, { reply_markup: { inline_keyboard: [menuRow()] } });
  } catch (_) { /* nothing to add */ }
  return false;
}

/* ── what the bot knows, read afresh for every card ───────────────────── */

async function placeNames() {
  const places = await require('../services/locationService').allPlaces();
  return (places || []).map((p) => String((p && p.name) || '').trim()).filter(Boolean);
}

/**
 * Everything a line is checked against. STRICT: a sheet that cannot be read
 * throws, and the card says so. A card must never print "recorded 0" for a
 * number it failed to read, or pass a customer line because the ledger was
 * not there to say the catalogue is already held.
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
  return {
    designs, places: await placeNames(), customers, stock,
    held: holdings.outstanding(ledger, decided), today: dates.todayInLagos(),
  };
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
 * The first VISIBLE sheet of an uploaded file as rows of cells, each row
 * keeping the sheet's own row number. A CSV keeps every cell as the text it
 * is (a code such as 0746 or 10/11 is never turned into a number or a date).
 *
 * The rows are the ones that HOLD something: from the first filled cell to
 * the last. The area a sheet declares (borders or formatting down to row
 * 1,500) says nothing about how long the entry is.
 *
 * @param {Buffer} buffer
 * @param {'xlsx'|'csv'} ext from the file's name
 * @returns {{ok: true, aoa: Array<Array<*>>, firstRow: number}|{ok: false, error: string}}
 */
function readSheetFile(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { ok: false, error: 'The file is empty.' };
  const isZip = buffer.length > 4 && buffer.subarray(0, 4).toString('latin1') === 'PK\u0003\u0004';
  if (ext === 'xlsx' && !isZip) return { ok: false, error: 'This file is not an Excel workbook. Save it as .xlsx or .csv and send it again.' };
  if (isZip && declaredUnpackedBytes(buffer) > MAX_UNPACKED_BYTES) return { ok: false, error: 'This workbook is too large. An entry is a short sheet: up to 150 rows.' };
  const XLSX = require('xlsx');
  let wb;
  try {
    wb = XLSX.read(buffer, { type: 'buffer', raw: true, cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false });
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
    return { ok: false, error: `The sheet holds more than ${READ_ROWS} rows. One entry takes up to ${ce.MAX_LINES} lines: send it in parts.` };
  }
  // From the first column that holds anything, 26 columns across.
  const view = { s: { r: top, c: left }, e: { r: bottom, c: Math.min(right, left + READ_COLS - 1) } };
  const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true, range: view });
  return { ok: true, aoa, firstRow: top + 1 };
}

/**
 * The sheet 📄 sends: the first sheet holds the column names and nothing
 * else (an example row left in would be read as an entry); the second says
 * how to fill it, with the places and the sizes as the bot knows them.
 * @param {string[]} places
 * @returns {Buffer}
 */
function buildTemplate(places) {
  const XLSX = require('xlsx');
  const wb = XLSX.utils.book_new();
  const entries = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADER]);
  entries['!cols'] = [14, 8, 18, 10, 28, 14].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, entries, 'Entries');
  const how = XLSX.utils.aoa_to_sheet([
    ['How to fill the sheet "Entries"'],
    [''],
    ['One row per line. Keep the first row (the column names) exactly as it is.'],
    ['Design', 'a design number from the stock sheet'],
    ['Size', 'Big or Small'],
    ['Place', (places || []).length ? `one of: ${places.join(', ')}` : 'an office, store or warehouse'],
    ['Quantity', 'a whole number'],
    ['Customer', 'leave EMPTY for catalogues that are with us; else a customer on the customer list'],
    ['Given on', 'only with a customer: the day it was given, like 15-Jul-2026 (may be left empty)'],
    [''],
    ['A row with no customer is a COUNT: it replaces the number recorded with us for that design, size and place.'],
    ['A row with a customer records that the customer holds that many.'],
    ['Nothing is saved until an admin approves.'],
    [''],
    ['Examples (do not type them into this sheet):'],
    ['77019', 'Big', (places || [])[0] || 'Place', 3, '', ''],
    ['77019', 'Big', (places || [])[0] || 'Place', 2, 'Customer name', '15-Jul-2026'],
  ]);
  how['!cols'] = [14, 60, 18, 10, 20, 14].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, how, 'How to fill');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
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
    'Send what you counted, one line each:',
    '`design, size, place, quantity`',
    '',
    'With a customer? Add the name and the day it was given.',
    '',
    `\`${d}, Big, ${place}, 3\``,
    `\`${d}, Big, ${place}, 2, Customer name, 15-Jul-2026\``,
    '',
    'Or send a sheet (.xlsx or .csv) with the same columns.',
  ];
  if ((places || []).length) lines.push(`Places: ${joinWithin(places.map(mdEscape), 600, ' · ')}`);
  return lines.join('\n');
}

/** A value shown inside `code` marks: the marks themselves cannot be part of it. */
const inCode = (v) => String(v == null ? '' : v).replace(/`/g, "'");

/** A card's text with its Markdown marks taken off (what is shown when Telegram refuses the marks). */
function plainOf(md) {
  // An escaped mark (\_) is the character itself; a bare mark is formatting and goes.
  return String(md).replace(/\\([_*`[\]])|[*_`]/g, (m, escaped) => escaped || '');
}

async function stripButtons(bot, chatId, messageId) {
  if (!messageId) return;
  try { await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }); } catch (_) { /* gone already */ }
}

/**
 * Put the flow's ONE card on screen.
 *
 *  - in place (a tap): the anchored message is edited;
 *  - `below` (the person typed or sent a file): a NEW message under theirs,
 *    and the card above it comes down. Sent first, removed second: there is
 *    never a moment with no card on screen.
 *
 * A card Telegram refuses for its marks is sent again as plain text: what
 * was read must always reach the screen.
 */
async function put(bot, chatId, userId, text, rows, { below = false } = {}) {
  const session = sessionStore.get(userId);
  const old = (session && session.flowMessageId) || null;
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
  const now = sessionStore.get(userId);
  if (now && now.type === SESSION_TYPE && mid) { now.flowMessageId = mid; sessionStore.set(userId, now); }
  if (old && mid && old !== mid) {
    try { await bot.deleteMessage(chatId, old); } catch (_) { await stripButtons(bot, chatId, old); }
  }
  return mid;
}

async function showDoor(bot, chatId, userId, opts = {}) {
  let places = [];
  let design = '';
  try { places = await placeNames(); } catch (_) { /* the card stands without the places line */ }
  try {
    const stock = await catalogStockRepo.getAll();
    const first = (stock || []).find((r) => !holdings.isLeftover(r));
    design = first ? first.design : '';
  } catch (_) { /* a made-up example stands in */ }
  const text = doorText(places.map(inCode), inCode(design));
  await put(bot, chatId, userId, opts.notice ? `${opts.notice}\n\n${text}` : text, doorRows(), { below: !!opts.below });
}

/** The lines typed so far, in the order they were sent. */
function typedText(session) {
  return (session.chunks || []).slice().sort((a, b) => a.id - b.id).map((c) => c.text).join('\n');
}

/**
 * Read what the session holds against the sheets as they are now, keep the
 * result on the session (it is what ✅ Submit sends) and draw the card.
 * @param {{below?: boolean, notice?: string, ctx?: object, ctxError?: Error}} [opts]
 *   `below`: under the person's last message (they typed or sent a file);
 *   else in place. `ctx` / `ctxError`: the records, or why they could not be
 *   read, when the caller has just tried (they are not read a second time).
 */
async function refresh(bot, chatId, userId, opts = {}) {
  const draw = (text, rows) => put(bot, chatId, userId, text, rows, { below: !!opts.below });
  const head = opts.notice ? `${opts.notice}\n\n` : '';
  let ctx = opts.ctx;
  let ctxError = opts.ctxError;
  if (!ctx && !ctxError) {
    try { ctx = await loadContext(); } catch (e) { ctxError = e; }
  }
  if (!ctx) {
    logger.warn(`catalogueEntryFlow: the records could not be read for ${userId}: ${ctxError && ctxError.message}`);
    const s = sessionStore.get(userId);
    if (!s || s.type !== SESSION_TYPE) return;
    s.entry = null;
    s.sendable = false;
    s.drawn = (s.chunks || []).length;
    sessionStore.set(userId, s);
    await draw(
      `${head}📥 *Catalogue entry*\n\n⚠️ The catalogue records could not be read just now, so nothing is shown.\nWhat you sent is kept. Tap 🔄 Try again in a minute.`,
      [[{ text: '🔄 Try again', callback_data: 'cen:retry' }], againRow()]);
    return;
  }
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) return;
  const laid = session.file
    ? ce.rowsFromSheet(session.file.aoa, { firstRow: session.file.firstRow })
    : ce.rowsFromText(typedText(session));
  const entry = ce.read(laid, ctx);
  session.entry = entry;
  session.step = 'check';
  session.drawn = (session.chunks || []).length;
  session.sendable = ce.sendable(entry);
  sessionStore.set(userId, session);
  const foot = session.file
    ? `_Sheet: ${mdEscape(session.file.name)}. Send the corrected sheet to replace it._`
    : '_More lines you send are added. ✏️ Send again starts over._';
  const rows = [];
  if (session.sendable) rows.push([{ text: '✅ Submit for approval', callback_data: 'cen:submit' }]);
  rows.push(againRow());
  // The notice above the card and the line below it share the one message with it.
  const room = MESSAGE_ROOM - head.length - foot.length - 2;
  await draw(`${head}${ce.checkCard(entry, room)}\n\n${foot}`, rows);
}

/* ── entry ────────────────────────────────────────────────────────────── */

async function start(bot, chatId, userId, messageId = null) {
  const id = String(userId);
  const answer = (text) => editOrSend(bot, chatId, messageId, text, { reply_markup: { inline_keyboard: [menuRow()] } });
  // A person's own chat with the bot has their own id: the door opens nowhere else.
  if (String(chatId) !== id) { await answer('📥 Catalogue Entry opens in your own chat with the bot.'); return; }
  const a = await access(id);
  if (a !== 'yes') { await answer(a === 'no' ? NOT_OPEN : NOT_CHECKED); return; }
  // An earlier card of this door keeps no working buttons.
  const before = sessionStore.get(id);
  if (before && before.type === SESSION_TYPE && before.flowMessageId && Number(before.flowMessageId) !== Number(messageId)) {
    await stripButtons(bot, chatId, before.flowMessageId);
  }
  sessionStore.set(id, {
    type: SESSION_TYPE, step: 'door', ttlMs: TTL_MS, chatId: String(chatId),
    flowMessageId: messageId || null, chunks: [], file: null, entry: null, drawn: 0, sendable: false,
  });
  await showDoor(bot, chatId, id);
}

/* ── typed lines ──────────────────────────────────────────────────────── */

const BEING_SENT = '⏳ This entry is being sent. Nothing was added.';

/** A step that broke: said once, in plain words; the entry is kept for another try. */
async function failed(bot, chatId, userId, where, e) {
  logger.error(`catalogueEntryFlow.${where} failed for ${userId}: ${e && e.message}`);
  try {
    await bot.sendMessage(chatId, '⚠️ That could not be read just now. Nothing was sent or saved. Send it again, or open 📥 Catalogue Entry again.',
      { reply_markup: { inline_keyboard: [menuRow()] } });
  } catch (_) { /* nothing more to say */ }
}

/**
 * A typed message while the door is open. Returns true when it was taken:
 * every message in the door's own chat.
 */
async function handleText(bot, msg) {
  const userId = String(msg.from.id);
  const chatId = msg.chat.id;
  const live = sessionStore.get(userId);
  if (!live || live.type !== SESSION_TYPE) return false;
  if (String(chatId) !== String(live.chatId)) return false; // a group, another chat: not the entry
  const text = String(msg.text || '');
  if (!text.trim()) return true;
  if (live._submitting) { try { await bot.sendMessage(chatId, BEING_SENT); } catch (_) { /* nothing to add */ } return true; }
  const word = text.trim().toLowerCase().replace(/^\/+/, '').replace(/[.!]+$/, '');
  if (word === 'cancel') { await cancel(bot, chatId, userId, true); return true; }

  // The lines join the entry NOW, before anything is awaited: Telegram cuts a
  // long message into several, and each part must be in the entry by the
  // time the first one is read. One card is drawn for all of them.
  let refusal = '';
  if (live.file) refusal = `📎 This entry came from the sheet *${mdEscape(live.file.name)}*, so typed lines are not added to it.\nCorrect the sheet and send it again, or tap ✏️ Send again to type the lines instead.`;
  else if ((live.chunks || []).length >= MAX_MESSAGES || typedText(live).length + text.length > MAX_TEXT) {
    refusal = '⚠️ That would make this entry too long, so it was not added. What is on the card is kept: submit it, then send the rest as a new entry.';
  } else {
    live.chunks = live.chunks || [];
    live.chunks.push({ id: Number(msg.message_id) || (live.chunks.length + 1), text });
    live.entry = null; // the card on screen no longer shows the whole entry
    sessionStore.set(userId, live);
  }

  await mutex.runExclusive(`cen:${userId}`, async () => {
    const session = sessionStore.get(userId);
    if (!session || session.type !== SESSION_TYPE) {
      try { await bot.sendMessage(chatId, '📥 Those lines arrived after the catalogue entry was closed. Nothing was added.'); } catch (_) { /* nothing to add */ }
      return;
    }
    if (session._submitting) { try { await bot.sendMessage(chatId, BEING_SENT); } catch (_) { /* nothing to add */ } return; }
    if (!await allowed(bot, chatId, userId)) return;
    const chunks = session.chunks || [];
    // An earlier part of the same paste already drew a card with these lines in it.
    if (!refusal && session.entry && session.drawn === chunks.length) return;

    let ctx;
    let ctxError;
    try { ctx = await loadContext(); } catch (e) { ctxError = e; /* refresh says so */ }
    // The lines just sent would take the entry past what one entry carries,
    // while the card above them could be sent: they are not added, and the
    // card stays as it was. (An entry that was never sendable is shown whole,
    // with what is wrong.)
    const drawn = Math.min(session.drawn || 0, chunks.length);
    if (ctx && !refusal && !session.file && session.sendable && drawn > 0 && drawn < chunks.length) {
      const all = ce.read(ce.rowsFromText(typedText(session)), ctx);
      if (all.tooMany || (ce.hasLines(all) && !ce.fits(all))) {
        session.chunks = chunks.slice(0, drawn);
        sessionStore.set(userId, session);
        refusal = '⚠️ With those lines the entry would be too long for one approval card, so they were not added.\nSubmit what is on the card, then send the rest as a new entry.';
      }
    }
    await refresh(bot, chatId, userId, { below: true, notice: refusal, ctx, ctxError });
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
  const live = sessionStore.get(userId);
  if (!live || live.type !== SESSION_TYPE) return false;
  if (String(chatId) !== String(live.chatId)) return false;
  if (live._submitting) { try { await bot.sendMessage(chatId, BEING_SENT); } catch (_) { /* nothing to add */ } return true; }
  // The card on screen is about to change: a ✅ Submit tapped on it while the
  // file is being fetched must not send the entry the file replaces.
  live.entry = null;
  sessionStore.set(userId, live);

  await mutex.runExclusive(`cen:${userId}`, async () => {
    const session = sessionStore.get(userId);
    if (!session || session.type !== SESSION_TYPE) return;
    if (session._submitting) { try { await bot.sendMessage(chatId, BEING_SENT); } catch (_) { /* nothing to add */ } return; }
    if (!await allowed(bot, chatId, userId)) return;
    // The card comes back under the file, with why it was not read on top.
    const again = (notice) => (session.file || (session.chunks || []).length
      ? refresh(bot, chatId, userId, { below: true, notice })
      : showDoor(bot, chatId, userId, { below: true, notice }));

    const doc = msg.document;
    if (!doc) { await again('🖼 A photo cannot be read. Send the sheet as a file (.xlsx or .csv), or type the lines.'); return; }
    const fullName = String(doc.file_name || 'sheet').replace(/\s+/g, ' ').trim();
    // The kind of file is read from the whole name; a long name is shown cut
    // in the middle, so what it ends in is still there.
    const ext = (fullName.includes('.') ? fullName.split('.').pop() : '').toLowerCase();
    const fileName = fullName.length <= 80 ? fullName : `${fullName.slice(0, 60)}…${fullName.slice(-19)}`;
    if (!ACCEPTED_EXTS.has(ext)) {
      await again(`📎 *${mdEscape(fileName)}* was not read: only .xlsx and .csv sheets are.${ext === 'xls' ? ' Save it as .xlsx and send it again.' : ''}`);
      return;
    }
    const tooBig = `📎 *${mdEscape(fileName)}* was not read: it is larger than 1 MB. An entry is a short sheet, up to 150 rows.`;
    if (Number(doc.file_size) > MAX_FILE_BYTES) { await again(tooBig); return; }
    let buffer;
    try {
      // Through the module, so a test can hand the bytes over.
      buffer = (await require('../utils/telegramFiles').downloadTelegramFile(bot, doc.file_id)).buffer;
    } catch (e) {
      logger.warn(`catalogueEntryFlow: download failed for ${userId}: ${e.message}`);
      await again(`📎 *${mdEscape(fileName)}* could not be fetched from Telegram. Send it again.`);
      return;
    }
    if (!Buffer.isBuffer(buffer) || buffer.length > MAX_FILE_BYTES) { await again(tooBig); return; }
    const sheet = readSheetFile(buffer, ext);
    if (!sheet.ok) { await again(`📎 *${mdEscape(fileName)}* was not read. ${mdEscape(sheet.error)}`); return; }
    const s = sessionStore.get(userId);
    if (!s || s.type !== SESSION_TYPE) return;
    // A sheet replaces whatever the entry held.
    s.file = { name: fileName, aoa: sheet.aoa, firstRow: sheet.firstRow };
    s.chunks = [];
    s.entry = null;
    sessionStore.set(userId, s);
    await refresh(bot, chatId, userId, { below: true });
  }).catch((e) => failed(bot, chatId, userId, 'handleFile', e));
  return true;
}

/* ── submit ───────────────────────────────────────────────────────────── */

/** This flow's own session while it is being sent, or null when the person has moved on to something else. */
function sending(userId) {
  const s = sessionStore.get(userId);
  return s && s.type === SESSION_TYPE && s._submitting ? s : null;
}

/** Say something when the card is no longer there to say it on. */
async function tell(bot, chatId, text) {
  try { await bot.sendMessage(chatId, text, { reply_markup: { inline_keyboard: [menuRow()] } }); } catch (_) { /* nothing more to say */ }
}

async function submit(bot, chatId, userId) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) return;
  // The card on screen is being redrawn (more lines, or a file, just arrived): its own tap follows.
  if (!session.entry) return;
  if (!ce.sendable(session.entry)) { await refresh(bot, chatId, userId); return; }
  if (!beginSubmit(session, userId)) return;
  const entry = session.entry;
  const cardId = session.flowMessageId;
  const approvalCards = require('../services/approvalCards');
  // Back to the card with a notice, when the card is still this flow's.
  const backToCard = async (notice) => {
    const s = sending(userId);
    if (!s) { await tell(bot, chatId, plainOf(notice)); return; }
    endSubmit(s, userId);
    await refresh(bot, chatId, userId, { notice });
  };

  let raised;
  let aj;
  try {
    aj = ce.toActionJSON(entry, {
      userId, source: session.file ? 'sheet' : 'typed', fileName: session.file ? session.file.name : '', date: dates.todayInLagos(),
    });
    raised = await require('../services/approvalGate').raise({
      requestId: require('../utils/idGenerator').requestId(), fresh: true, bot,
      userId, actionJSON: aj, riskReason: 'Catalogue entry requires approval',
      auditMeta: { lines: aj.counts.length + aj.holdings.length, source: aj.source },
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
      try { by = `, sent by ${mdEscape(await approvalCards.resolveUserLabel(twin.raisedBy, bot))}`; } catch (_) { /* unnamed */ }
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
  // Only this flow's own session is closed: the person may have opened something else meanwhile.
  if (sending(userId)) sessionStore.clear(userId);
  const text = lines.join('\n');
  const markup = { inline_keyboard: [
    [{ text: '🔔 Remind approvers', callback_data: `apg:nudge:${requestId}` }, { text: '📋 Status', callback_data: `apg:st:${requestId}` }],
    menuRow(),
  ] };
  try {
    await editOrSend(bot, chatId, cardId, text, { parse_mode: 'Markdown', reply_markup: markup });
  } catch (e) {
    logger.warn(`catalogueEntryFlow: the receipt of ${requestId} was refused as drawn: ${e.message}`);
    try { await bot.sendMessage(chatId, plainOf(text), { reply_markup: markup }); } catch (e2) {
      logger.error(`catalogueEntryFlow: the receipt of ${requestId} could not be shown: ${e2.message}`);
    }
  }
}

/* ── the other taps ───────────────────────────────────────────────────── */

async function cancel(bot, chatId, userId, below = false) {
  const session = sessionStore.get(userId);
  if (!session || session.type !== SESSION_TYPE) return;
  const mid = session.flowMessageId;
  sessionStore.clear(userId, 'cancelled');
  const text = '❌ Catalogue entry cancelled. Nothing was sent.';
  const opts = { reply_markup: { inline_keyboard: [menuRow()] } };
  if (below && mid) {
    // Typed "cancel": the answer goes under it, and the card above comes down.
    await bot.sendMessage(chatId, text, opts);
    try { await bot.deleteMessage(chatId, mid); } catch (_) { await stripButtons(bot, chatId, mid); }
    return;
  }
  await editOrSend(bot, chatId, mid, text, opts);
}

async function sendTemplate(bot, chatId) {
  let places = [];
  try { places = await placeNames(); } catch (_) { /* the sheet stands without them */ }
  await bot.sendDocument(chatId, buildTemplate(places), {
    caption: '📄 Catalogue entry sheet. Fill one row per line in the sheet "Entries", keep its first row, and send the file back here.',
  }, { filename: 'catalogue-entry.xlsx', contentType: XLSX_MIME });
}

async function handleCallback(bot, query) {
  const data = String(query.data || '');
  if (!data.startsWith('cen:')) return false;
  const userId = String(query.from.id);
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const tapped = query.message && query.message.message_id;
  let answered = false;
  const answer = async (text) => {
    if (answered) return;
    answered = true;
    try { await bot.answerCallbackQuery(query.id, text ? { text } : undefined); } catch (_) { /* ignore */ }
  };
  try {
    const session = sessionStore.get(userId);
    if (!session || session.type !== SESSION_TYPE || String(session.chatId) !== String(chatId)) {
      await answer('That catalogue entry is closed. Open 📥 Catalogue Entry again.');
      await stripButtons(bot, chatId, tapped);
      return true;
    }
    // Only the card at the bottom is the entry: an older card must not send or cancel it.
    if (session.flowMessageId && tapped && Number(tapped) !== Number(session.flowMessageId)) {
      await answer('That card is an older one. Use the card at the bottom.');
      await stripButtons(bot, chatId, tapped);
      return true;
    }
    if (session._submitting) { await answer('This entry is being sent.'); return true; }
    await answer();
    if (!await allowed(bot, chatId, userId)) return true;
    const op = data.slice('cen:'.length);
    if (op === 'cancel') { await cancel(bot, chatId, userId); return true; }
    if (op === 'tpl') { await sendTemplate(bot, chatId); return true; }
    if (op === 'submit') { await submit(bot, chatId, userId); return true; }
    if (op === 'retry') { await refresh(bot, chatId, userId); return true; }
    if (op === 'again') {
      const s = sessionStore.get(userId);
      s.chunks = []; s.file = null; s.entry = null; s.drawn = 0; s.sendable = false; s.step = 'door';
      sessionStore.set(userId, s);
      await showDoor(bot, chatId, userId);
      return true;
    }
  } catch (e) {
    logger.error(`catalogueEntryFlow.handleCallback ${data} failed for ${userId}: ${e.message}`);
    await answer();
    await tell(bot, chatId, '⚠️ Something went wrong with that tap. Open 📥 Catalogue Entry again.');
  }
  return true;
}

module.exports = {
  SESSION_TYPE, CODE,
  start, handleCallback, handleText, handleFile,
  _internals: { access, loadContext, readSheetFile, buildTemplate, doorText, declaredUnpackedBytes, plainOf },
};
