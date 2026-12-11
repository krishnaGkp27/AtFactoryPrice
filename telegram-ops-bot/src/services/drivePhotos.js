'use strict';

/**
 * DRV-1 (11-Dec-2026) — 📥 Photos from Drive: the pure half
 * (specs/DRV-1_PHOTOS_FROM_DRIVE.md §5). No I/O here: the flow reads Drive,
 * the stock sheet and DesignAssets, and hands the rows to these functions.
 *
 * - parseFileName: file name → design (as the stock sheet spells it) + page.
 *   Nothing is guessed: a name that matches no design leaves it empty (D5).
 * - sortFiles / splitListing: the order the pictures are offered in, and the
 *   files that cannot be used (not a JPEG / PNG / WebP, or over 25 MB).
 * - containersFor: the arrival batches that hold a design (D6).
 * - sourceNote / driveIdOf / sentFileIds: the Drive file id kept in the
 *   DesignAssets Notes cell, so a picture already sent is not offered again (D9).
 * - summaryLine: the one line the other admins read on the approval request.
 *
 * - the card builders of the flow (home, one picture, prompts, the approval
 *   preview): pure text and keyboards, so they are unit-tested here. Every
 *   card text is PLAIN (no parse_mode) except previewCaption, which the
 *   approval notice sends as legacy Markdown and therefore escapes.
 */

const shadeList = require('../utils/shadeList');
const { countWithin, joinWithin } = require('../utils/textBudget');

/** The largest Drive file the door downloads (25 MB). */
const MAX_BYTES = 25 * 1024 * 1024;

/** Picture types the door can show and the reader can read. */
const PICTURE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

/** Statuses of a DesignAssets row whose Drive picture counts as SENT. */
const SENT_STATUSES = Object.freeze(['pending', 'active', 'replaced']);

/** One reading of a design code: letter case and every space ignored. */
function designKey(v) {
  return String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase();
}

/** Map design key → the spelling of the stock sheet (the first one seen). */
function designIndex(designsInStock) {
  const idx = new Map();
  if (!designsInStock) return idx;
  for (const d of designsInStock) {
    const spelled = String(d == null ? '' : d).trim();
    const k = designKey(spelled);
    if (k && !idx.has(k)) idx.set(k, spelled);
  }
  return idx;
}

// `-2`, `_2`, ` - 2`, ` 2`, `(2)` / ` (2)` — one or two digits at the end of the name.
const PAGE_MARK = /^(.*?)(?:\s*\((\d{1,2})\)|\s*[-_]\s*(\d{1,2})|\s+(\d{1,2}))$/;

/**
 * Design and page from a Drive file name (§5).
 *
 * 1. Drop the extension, trim.
 * 2. The name ends in a page mark (`-2`, `_2`, ` - 2`, ` 2`, `(2)`): the part
 *    before it and the page are kept as `mark` (whatever is in stock).
 * 3. The whole name is a design in stock (letter case and inner spaces
 *    ignored) AND the part before the mark is a design in stock too → the
 *    name fits two designs: the design is NOT set; `both` names them.
 * 4. Else the whole name is a design in stock → that design, no page.
 * 5. Else the part before the mark is a design in stock → that design, that page.
 * 6. Else the design is not set.
 *
 * `90253-A.jpg` → 90253-A · `9121-2.jpg` → 9121 page 2 · `9059-C-2.jpg` →
 * 9059-C page 2 · `9121 - 2.jpg` → 9121 page 2 · `9121 2.jpg` with 9121 AND
 * 91212 in stock → not set (both named).
 *
 * @param {string} name                the Drive file name
 * @param {Iterable<string>} designsInStock  design codes as the stock sheet writes them
 * @returns {{design: string, page: number|null, base: string,
 *   mark?: {before: string, page: number}, both?: {whole: string, before: string, page: number}}}
 *   design '' when not found; page null when the name carries none
 */
function parseFileName(name, designsInStock) {
  const base = String(name == null ? '' : name).trim().replace(/\.[A-Za-z0-9]{1,5}$/, '').trim();
  const idx = designIndex(designsInStock);
  const m = base.match(PAGE_MARK);
  const markPage = m ? Number(m[2] || m[3] || m[4]) : 0;
  const mark = m && markPage >= 1 ? { before: m[1].trim(), page: markPage } : null;
  const withMark = (r) => (mark ? { ...r, mark } : r);
  const whole = idx.get(designKey(base));
  const before = mark ? idx.get(designKey(mark.before)) : '';
  if (whole && before) return { design: '', page: null, base, mark, both: { whole, before, page: mark.page } };
  if (whole) return withMark({ design: whole, page: null, base });
  if (before) return { design: before, page: mark.page, base, mark };
  return withMark({ design: '', page: null, base });
}

/**
 * The page a typed design takes from the file name's mark (review D9): the
 * mark's page only when the typed design IS the part before the mark.
 * @param {{before: string, page: number}|undefined} mark
 * @param {string} design
 * @returns {number|null}
 */
function pageForDesign(mark, design) {
  if (!mark || !designKey(design)) return null;
  return designKey(mark.before) === designKey(design) ? mark.page : null;
}

/** Name comparison with the numbers compared as numbers (`9121-2` before `9121-10`). */
function compareNames(a, b) {
  const x = String(a == null ? '' : a);
  const y = String(b == null ? '' : b);
  const c = x.localeCompare(y, 'en', { numeric: true, sensitivity: 'base' });
  if (c) return c;
  return x < y ? -1 : (x > y ? 1 : 0);
}

/**
 * The files in the order they are offered: by name, numbers as numbers.
 * Returns a new array; the input is not touched.
 * @param {Array<{name: string, id?: string}>} files
 */
function sortFiles(files) {
  return (Array.isArray(files) ? files.slice() : []).sort((a, b) => (
    compareNames(a && a.name, b && b.name) || compareNames(a && a.id, b && b.id)
  ));
}

/**
 * Split a folder listing into the pictures the door can use and the files it
 * cannot (named with the reason, for the home card's ⚠️ line). Both sorted.
 * A size Drive does not state is left to the download's own cap.
 * @param {Array<{id: string, name: string, mimeType: string, size?: (number|string)}>} files
 * @returns {{pictures: Array<object>, unusable: Array<{name: string, why: string}>}}
 */
function splitListing(files) {
  const pictures = [];
  const unusable = [];
  for (const f of sortFiles(files)) {
    if (!f) continue;
    const type = String(f.mimeType || '').toLowerCase();
    const size = f.size === undefined || f.size === null || f.size === '' ? null : Number(f.size);
    if (!PICTURE_TYPES.includes(type)) {
      unusable.push({ name: String(f.name || ''), why: 'not a JPEG, PNG or WebP picture' });
    } else if (size !== null && Number.isFinite(size) && size > MAX_BYTES) {
      unusable.push({ name: String(f.name || ''), why: 'over 25 MB' });
    } else {
      pictures.push(f);
    }
  }
  return { pictures, unusable };
}

/**
 * The arrival batches (containers, Inventory column V) that hold a design:
 * distinct, non-empty, any status, in the order the sheet lists them. Two
 * spellings of one batch (`Dec26`, `DEC26`) are one; the first is kept.
 * @param {string} design
 * @param {Array<{design: string, arrivalBatch: string}>} inventoryRows
 * @returns {string[]}
 */
function containersFor(design, inventoryRows) {
  const want = designKey(design);
  if (!want || !Array.isArray(inventoryRows)) return [];
  const seen = new Set();
  const out = [];
  for (const r of inventoryRows) {
    if (!r || designKey(r.design) !== want) continue;
    const batch = String(r.arrivalBatch == null ? '' : r.arrivalBatch).trim();
    if (!batch) continue;
    const k = batch.toUpperCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(batch);
  }
  return out;
}

/**
 * The DesignAssets Notes cell of a picture sent from Drive.
 * @param {{id: string, name: string}} file
 * @returns {string} `drive:<id> · <name>`
 */
function sourceNote(file) {
  const id = String((file && file.id) || '').trim();
  const name = String((file && file.name) || '').trim();
  return `drive:${id} · ${name}`;
}

/** The Drive file id written in a Notes cell by {@link sourceNote}, or ''. */
function driveIdOf(note) {
  const m = String(note == null ? '' : note).match(/(?:^|\s)drive:([A-Za-z0-9_-]+)/);
  return m ? m[1] : '';
}

/**
 * The Drive file ids already SENT: on a DesignAssets row that is pending,
 * active or replaced. A rejected (`inactive`) row does not count, so its
 * picture is offered again (D9).
 * @param {Array<{status: string, notes: string}>} designAssetRows
 * @returns {Set<string>}
 */
function sentFileIds(designAssetRows) {
  const out = new Set();
  for (const r of Array.isArray(designAssetRows) ? designAssetRows : []) {
    if (!r) continue;
    const status = String(r.status || '').trim().toLowerCase();
    if (!SENT_STATUSES.includes(status)) continue;
    const id = driveIdOf(r.notes);
    if (id) out.add(id);
  }
  return out;
}

/**
 * The summary line of the approval request the other admins read.
 * `Product photo: 9121 · Dec26 · page 1 · 12 shades — from Drive (9121-1.jpg)`;
 * a Generic photo (blank container) reads `all containers`; no page → no page part.
 * @param {{design: string, container: string, page: (number|null), shadeCount: number, fileName: string}} p
 */
function summaryLine({ design, container, page, shadeCount, fileName } = {}) {
  const parts = [String(design || '').trim()];
  parts.push(String(container || '').trim() || 'all containers');
  if (page) parts.push(`page ${page}`);
  const n = Number(shadeCount) || 0;
  parts.push(`${n} shade${n === 1 ? '' : 's'}`);
  return `Product photo: ${parts.join(' · ')} — from Drive (${String(fileName || '').trim()})`;
}

/* ── card builders (DRV-1 §4) ─────────────────────────────────────────── */

/** Telegram's limit on a photo caption, and on a message text. */
const CAPTION_MAX = 1024;
const TEXT_MAX = 4096;
/** Callback namespace of the door. */
const NS = 'dpi';

/** A value cut to `n` characters with an ellipsis (a file name can be very long). */
function cut(v, n) {
  const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** Legacy-Markdown escape (the approval preview is sent with parse_mode Markdown). */
function mdEscape(v) {
  return String(v == null ? '' : v).replace(/[_*`[]/g, '\\$&');
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The home card's reader line. */
function readerLine(name) {
  if (name === 'Claude' || name === 'OpenAI') return `🤖 Reader: ${name}`;
  return '🤖 Reader: not connected — you type each list';
}

/** The sharing advice under a missing or unreadable folder. */
function shareLines(email) {
  return ['The folder must be shared, view only, with:', email || '(the bot has no Google account set up)'];
}

/**
 * The home card (§4.1).
 * @param {{folderName: string, pictures: number, alreadySent: number, toDo: number,
 *   reader: (string|null), unusable?: Array<{name: string}>, subfolders?: number, truncated?: boolean}} h
 * @returns {{text: string, keyboard: object}}
 */
function homeCard(h) {
  const lines = ['📥 Photos from Drive', `📁 ${cut(h.folderName || 'Drive folder', 200)}`];
  const pictures = Number(h.pictures) || 0;
  const toDo = Number(h.toDo) || 0;
  if (!pictures) lines.push('No pictures in this folder.');
  else lines.push(`${plural(pictures, 'picture', 'pictures')} · ${Number(h.alreadySent) || 0} already sent · ${toDo} to do`);
  lines.push(readerLine(h.reader));
  const unusable = Array.isArray(h.unusable) ? h.unusable : [];
  if (unusable.length) {
    lines.push(`⚠️ ${plural(unusable.length, 'file cannot', 'files cannot')} be used: ${joinWithin(unusable.map((u) => cut(u.name, 80)), 900)}`);
  }
  if (h.subfolders) lines.push(`ℹ️ ${plural(Number(h.subfolders), 'subfolder', 'subfolders')} ignored`);
  if (h.truncated) lines.push('⚠️ The folder holds more than 1,000 files: only the first 1,000 were read.');
  if (pictures && !toDo) lines.push('', '✅ Every picture in this folder was already sent.');
  const rows = [];
  if (toDo) rows.push([{ text: `▶ Start (${toDo})`, callback_data: `${NS}:go` }]);
  rows.push([{ text: '📁 Change folder', callback_data: `${NS}:fold` }]);
  rows.push([{ text: '❌ Close', callback_data: `${NS}:close` }]);
  return { text: lines.join('\n'), keyboard: { inline_keyboard: rows } };
}

/** No folder set yet (§4.1): the card is also the folder prompt. */
function noFolderCard(email) {
  return {
    text: ['📥 Photos from Drive', 'No Drive folder is set yet.', 'Send the folder\'s link here.', '', ...shareLines(email)].join('\n'),
    keyboard: { inline_keyboard: [[{ text: '❌ Close', callback_data: `${NS}:close` }]] },
  };
}

/** The folder in Settings cannot be opened (§4.1). */
function folderFailedCard(reason, email) {
  return {
    text: ['📥 Photos from Drive', '⚠️ The bot cannot open this folder.', reason, '', ...shareLines(email)].join('\n'),
    keyboard: { inline_keyboard: [
      [{ text: '🔄 Try again', callback_data: `${NS}:retry` }, { text: '📁 Change folder', callback_data: `${NS}:fold` }],
      [{ text: '❌ Close', callback_data: `${NS}:close` }],
    ] },
  };
}

/**
 * The stock or DesignAssets sheet (or Settings) could not be read (§4.1).
 * `inRun`: during a run the way out is ❌ Stop, else ❌ Close.
 */
function recordsFailedCard({ inRun = false } = {}) {
  return {
    text: '⚠️ The records could not be read right now. Nothing is shown rather than a wrong list.',
    keyboard: { inline_keyboard: [[
      { text: '🔄 Try again', callback_data: `${NS}:retry` },
      inRun ? { text: '❌ Stop', callback_data: `${NS}:stop` } : { text: '❌ Close', callback_data: `${NS}:close` },
    ]] },
  };
}

/**
 * A picture that could not be fetched from Drive, or is not a picture the
 * bot can read. Nothing is skipped silently: the admin chooses.
 * @param {{index: number, total: number, fileName: string, reason: string, retry?: boolean}} p
 */
function pictureFailedCard({ index, total, fileName, reason, retry = true }) {
  const row = [];
  if (retry) row.push({ text: '🔄 Try again', callback_data: `${NS}:retry` });
  row.push({ text: '⏭ Skip', callback_data: `${NS}:skip` });
  row.push({ text: '❌ Stop', callback_data: `${NS}:stop` });
  return {
    text: [`⚠️ Picture ${index} of ${total} could not be fetched.`, `📄 ${cut(fileName, 150)}`, reason].join('\n'),
    keyboard: { inline_keyboard: [row] },
  };
}

/** The transient line while a picture is fetched and read. */
function fetchingLine(index, total) {
  return `⏳ Fetching picture ${index} of ${total} …`;
}

/** The end of a run (§4.5 step 7) or a stop. */
function doneCard({ sent = 0, skipped = 0, stopped = false } = {}) {
  return {
    text: `${stopped ? '❌ Stopped' : '📥 Done'} · ${sent} sent · ${skipped} skipped`,
    keyboard: { inline_keyboard: [[
      { text: '📥 Photos from Drive', callback_data: `${NS}:home` },
      { text: '❌ Close', callback_data: `${NS}:close` },
    ]] },
  };
}

/** The container as the card names it: '' = Generic. */
function containerLabel(container) {
  return container ? String(container) : 'all containers';
}

/**
 * Send is drawn only when design, container and at least one shade are set
 * (§4.2), and the card's photo carries the stamp of that design (review D2:
 * `photoOk` false = the photo on screen is stamped with another design).
 */
function sendable(card) {
  return Boolean(card && card.design && card.container !== null && card.container !== undefined
    && Array.isArray(card.shades) && card.shades.length && !card.alreadySent && !card.sentRef
    && card.photoOk !== false);
}

function sourceLine(card) {
  const shades = Array.isArray(card.shades) ? card.shades : [];
  if (!shades.length) return '⚠️ No shades yet — tap 📝 Type the whole list';
  switch (card.source) {
    case 'claude': return '🤖 Read by Claude — check every number and name';
    case 'openai': return '🤖 Read by OpenAI — check every number and name';
    case 'earlier': return `📋 From the earlier photo of ${cut(card.design, 40)} — check`;
    case 'typed': return '✍️ Typed by you';
    default: return '⚠️ Check every number and name';
  }
}

/** Where the whole list is seen when the card cannot hold it (review B3). */
const MORE_WHERE = ' (see 📝 Type the whole list)';
/** Room kept for " … +NN more" and {@link MORE_WHERE}. */
const MORE_ROOM = 24 + MORE_WHERE.length;

/**
 * The caption of one picture (§4.2), always within 1,024 characters: the
 * shade list is cut at a whole entry and the rest counted.
 * @param {object} card  design, page, index, total, fileName, container (null = not
 *   chosen, '' = Generic), shades, source, confidence, livePages, mode,
 *   otherPagesWaiting, notice, sentRef
 * @returns {string}
 */
function cardCaption(card) {
  const design = cut(card.design, 40);
  const head = design
    ? `📷 ${design}${card.page ? ` · page ${card.page}` : ''} · picture ${card.index} of ${card.total}`
    : `📷 Design not set · picture ${card.index} of ${card.total}`;
  const lines = [head, `📄 ${cut(card.fileName, 150)}`];
  if (!design && card.both) {
    lines.push(`⚠️ The file name fits two designs in stock: ${cut(card.both.whole, 40)} and ${cut(card.both.before, 40)} page ${card.both.page} — tap 🔢 Change design`);
  } else if (!design) lines.push('⚠️ The file name matches no design in stock — tap 🔢 Change design');
  if (card.container === null || card.container === undefined) lines.push('⚠️ Choose the container');
  else if (card.container === '') lines.push('🚢 Container: 🌐 Generic (all containers)');
  else lines.push(`🚢 Container: ${cut(card.container, 40)}`);
  const live = Number(card.livePages) || 0;
  if (design && card.container !== null && card.container !== undefined && live) {
    if (card.mode === 'replace') {
      lines.push(`♻️ Replaces the ${plural(live, 'live page', 'live pages')} of ${design} (${containerLabel(cut(card.container, 40))}) when approved`);
      if (card.otherPagesWaiting) lines.push(`Have this one approved before the other pages of ${design}.`);
    } else {
      lines.push(`📑 ${design} has ${plural(live, 'page', 'pages')} live for ${containerLabel(cut(card.container, 40))} — this adds page ${live + 1}`);
    }
  }
  for (const note of Array.isArray(card.orderNotes) ? card.orderNotes : []) lines.push(cut(note, 200));
  lines.push(sourceLine(card));
  const shades = Array.isArray(card.shades) ? card.shades : [];
  const fromReader = card.source === 'claude' || card.source === 'openai';
  if (fromReader && shades.length && typeof card.confidence === 'number' && card.confidence < 0.5) {
    lines.push('⚠️ The reader was not sure.');
  }
  const tail = [];
  if (card.notice) tail.push(cut(card.notice, 300));
  if (card.sentRef) {
    tail.push(card.unnotified
      ? `✅ Sent for approval · ${card.sentRef} — No admin could be messaged: it is waiting in 🛂 Approvals.`
      : `✅ Sent for approval · ${card.sentRef} — waiting for the second admin`);
  }
  if (shades.length) {
    lines.push(`Shades (${shades.length}):`);
    const fixed = [...lines, ...tail].join('\n').length + 1 + (tail.length ? 1 : 0);
    const items = shades.map((s) => `${s.number}. ${s.name}`);
    const room = CAPTION_MAX - fixed - MORE_ROOM;
    const n = countWithin(items, Math.max(0, room), ' • ');
    lines.push(n === items.length ? items.join(' • ') : `${items.slice(0, n).join(' • ')} … +${items.length - n} more${MORE_WHERE}`);
  }
  let text = [...lines, ...tail].join('\n');
  if (text.length > CAPTION_MAX) text = `${text.slice(0, CAPTION_MAX - 1)}…`; // a last guard; never reached by design
  return text;
}

/**
 * The buttons of one picture (§4.2, §4.4). `card.picking` draws the
 * container picker in their place; `card.pickList` holds its chips.
 * @returns {{inline_keyboard: Array}}
 */
function cardKeyboard(card) {
  if (card.sentRef) return { inline_keyboard: [] };
  const chips = (list) => {
    const rows = [];
    (Array.isArray(list) ? list : []).forEach((c, i) => {
      const b = { text: `🚢 ${cut(c, 30)}`, callback_data: `${NS}:ct:${i}` };
      if (!rows.length || rows[rows.length - 1].length >= 2) rows.push([b]); else rows[rows.length - 1].push(b);
    });
    return rows;
  };
  if (card.picking) {
    return { inline_keyboard: [
      ...chips(card.pickList),
      [{ text: '📋 All containers', callback_data: `${NS}:ct:all` }],
      [{ text: '🌐 Generic (all containers)', callback_data: `${NS}:ct:g` }],
      [{ text: '⬅ Back to the picture', callback_data: `${NS}:back` }],
    ] };
  }
  const rows = [];
  if (sendable(card)) rows.push([{ text: '✅ Send for approval', callback_data: `${NS}:send` }]);
  if (card.photoOk === false) rows.push([{ text: '🔄 Try again', callback_data: `${NS}:retry` }]);
  rows.push([
    { text: '✏️ Fix some shades', callback_data: `${NS}:fix` },
    { text: '📝 Type the whole list', callback_data: `${NS}:whole` },
  ]);
  const live = Number(card.livePages) || 0;
  if (card.design && card.container !== null && card.container !== undefined && live) {
    rows.push([
      { text: `➕ Add as page ${live + 1}${card.mode === 'replace' ? '' : ' ✓'}`, callback_data: `${NS}:md:a` },
      { text: `♻️ Replace them${card.mode === 'replace' ? ' ✓' : ''}`, callback_data: `${NS}:md:r` },
    ]);
  }
  if (card.design && (card.container === null || card.container === undefined)) rows.push(...chips(card.pickList));
  rows.push([
    { text: '🚢 Change container', callback_data: `${NS}:ct` },
    { text: '🔢 Change design', callback_data: `${NS}:dz` },
  ]);
  rows.push([
    { text: '⏭ Skip', callback_data: `${NS}:skip` },
    { text: '❌ Stop', callback_data: `${NS}:stop` },
  ]);
  return { inline_keyboard: rows };
}

/** The ⬅ Back row of a typed-step prompt. */
function backRow(toHome = false) {
  return [{ text: toHome ? '⬅ Back' : '⬅ Back to the picture', callback_data: `${NS}:back` }];
}

/**
 * The prompt of a typed step (§4.3). `whole` carries the current list as a
 * tap-to-copy line, so it is HTML: `parseMode` says so and every dynamic
 * value is HTML-escaped.
 * @param {'fix'|'whole'|'design'|'folder'} kind
 * @param {{shades?: Array, design?: string, email?: string, refusal?: string}} [p]
 * @returns {{text: string, parseMode: (string|null), keyboard: object}}
 */
function promptCard(kind, p = {}) {
  const refusal = p.refusal ? `⚠️ ${cut(p.refusal, 400)}\n\n` : '';
  const keyboard = { inline_keyboard: [backRow(kind === 'folder')] };
  if (kind === 'whole') {
    const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const now = shadeList.copyLine(p.shades || []);
    const lines = [
      '📝 Type the whole list — it replaces the list on the card.',
      '1:Black, 2:Navy, 3:Grey — or plain names in order: Black, Navy, Grey',
      'Commas or new lines between entries. Do not mix numbered and plain entries.',
    ];
    if (now) lines.push('', 'The list now (tap to copy):', `<code>${esc(now)}</code>`);
    lines.push('', 'Type cancel to go back.');
    return { text: esc(refusal) + lines.join('\n'), parseMode: 'HTML', keyboard };
  }
  if (kind === 'fix') {
    const now = shadeList.format(p.shades || []);
    const lines = [
      '✏️ Fix some shades — send only what changes:',
      '3:Navy, 7:Dark Green sets or adds those shades',
      '-5 removes shade 5',
      'Commas or new lines between entries. Every entry carries its number.',
    ];
    if (now) lines.push('', `Now: ${now}`);
    lines.push('', 'Type cancel to go back.');
    return { text: refusal + lines.join('\n'), parseMode: null, keyboard };
  }
  if (kind === 'design') {
    return {
      text: `${refusal}🔢 Type the design number as the stock sheet writes it (letter case and spaces do not matter).\n\nType cancel to go back.`,
      parseMode: null, keyboard,
    };
  }
  return {
    text: [`${refusal}📁 Send the link of the Drive folder (or its id).`, '', ...shareLines(p.email), '', 'Type cancel to go back.'].join('\n'),
    parseMode: null, keyboard,
  };
}

/**
 * The caption of the photo every other admin is sent with the approval
 * request. Sent as legacy Markdown by approvalEvents, so every value is
 * escaped; within 1,024 characters.
 * @param {{design: string, container: string, page?: (number|null), shades: Array}} p
 */
function previewCaption({ design, container, page, shades }) {
  const head = [
    `📷 ${mdEscape(cut(design, 40))}${page ? ` · page ${page}` : ''} — preview from Drive`,
    `🚢 ${mdEscape(containerLabel(cut(container, 40)))}`,
  ].join('\n');
  const items = (Array.isArray(shades) ? shades : []).map((s) => mdEscape(`${s.number}. ${s.name}`));
  const room = CAPTION_MAX - head.length - 1 - 24;
  const n = countWithin(items, Math.max(0, room), '\n');
  const list = n === items.length ? items.join('\n') : `${items.slice(0, n).join('\n')}\n… +${items.length - n} more`;
  return list ? `${head}\n${list}` : head;
}

module.exports = {
  MAX_BYTES,
  PICTURE_TYPES,
  SENT_STATUSES,
  designKey,
  parseFileName,
  pageForDesign,
  sortFiles,
  splitListing,
  containersFor,
  sourceNote,
  driveIdOf,
  sentFileIds,
  summaryLine,
  CAPTION_MAX,
  TEXT_MAX,
  NS,
  cut,
  mdEscape,
  readerLine,
  homeCard,
  noFolderCard,
  folderFailedCard,
  recordsFailedCard,
  pictureFailedCard,
  fetchingLine,
  doneCard,
  sendable,
  cardCaption,
  cardKeyboard,
  promptCard,
  previewCaption,
};
