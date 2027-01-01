/**
 * Google Sheets API client. Uses service account credentials from config.
 * All API calls include retry with exponential backoff for quota/rate-limit errors.
 */

const { google } = require('googleapis');
const { performance } = require('perf_hooks');
const config = require('../config');
const logger = require('../utils/logger');

let sheets = null;
let auth = null;

const MAX_RETRIES = 5;
const BASE_DELAY_MS = 2000;

/** True for a quota / rate-limit refusal (gaxios reports the code as a NUMBER or a STRING). */
function isQuotaError(err) {
  const code = Number(err?.code) || Number(err?.response?.status) || Number(err?.status) || 0;
  if (code === 429) return true;
  const reason = String(err?.errors?.[0]?.reason || err?.response?.data?.error?.status || '').toLowerCase();
  if (reason.includes('ratelimit') || reason.includes('resource_exhausted') || reason.includes('quota')) return true;
  const msg = (err?.message || '').toLowerCase();
  return msg.includes('quota') || msg.includes('rate limit') || msg.includes('too many requests');
}

/**
 * CAT-E1 — did Google REFUSE this write, so that nothing of it was written?
 * A quota refusal and a 4xx answer are refusals. Anything else (no answer,
 * a broken connection, a 5xx) does not say: the request may still have been
 * applied, or may yet be. A caller words its message by this.
 * @param {*} err
 * @returns {boolean}
 */
function wasRefused(err) {
  if (!err) return false;
  if (err.code === 'SHEETS_QUOTA' || isQuotaError(err)) return true;
  const code = Number(err.code) || Number(err.response && err.response.status) || Number(err.status) || 0;
  return code >= 400 && code < 500;
}

function isRetryableError(err) {
  const code = Number(err?.code) || Number(err?.response?.status) || Number(err?.status) || 0;
  if (code === 503) return true;
  return isQuotaError(err);
}

/**
 * QTA-1 — the message an admin reads when the retries are spent. The raw
 * Google text ("Quota exceeded for quota metric 'Write requests' … for
 * consumer 'project_number:…'") says nothing about what to do; this does.
 * The original error rides as `cause` for the log.
 */
function quotaExhaustedError(err, label, kind = 'reads') {
  const e = new Error(`Google Sheets is rate-limiting ${kind} right now — wait one minute, then tap again. `
    + `(${label})`);
  e.code = 'SHEETS_QUOTA';
  e.cause = err;
  return e;
}

/**
 * @param {Function} fn
 * @param {string} [label]
 * @param {'reads'|'writes'} [kind]
 * @param {{retry503?: boolean}} [opts]  `retry503: false` — a 503 is NOT
 *   sent again. A 503 does not say whether Google applied the request: for a
 *   read or an update of fixed cells sending it again is harmless, for an
 *   APPEND it can write the same rows twice. A quota refusal (429) is still
 *   retried: Google refused it, so nothing was written.
 */
async function withRetry(fn, label = 'sheets', kind = 'reads', opts = {}) {
  const retryable = opts.retry503 === false ? isQuotaError : isRetryableError;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < MAX_RETRIES && retryable(err)) {
        const delay = BASE_DELAY_MS * Math.pow(2, attempt) + Math.random() * 1000;
        logger.warn(`[${label}] Quota/rate error (attempt ${attempt + 1}/${MAX_RETRIES}), retrying in ${Math.round(delay)}ms...`);
        await _governor.sleep(delay);
        continue;
      }
      if (isQuotaError(err)) {
        logger.error(`[${label}] Sheets quota still refused after ${MAX_RETRIES} retries: ${err?.message}`);
        throw quotaExhaustedError(err, label, kind);
      }
      throw err;
    }
  }
}

/* ── QTA-1: client-side write governor ─────────────────────────────────────
 * Google allows 60 WRITE requests per minute per user on the Sheets API, and
 * the service account is one user for every flow, scheduler and sentinel at
 * once. A 20-item sale used to make ~60 writes on its own, and when the
 * burst crossed the cap Google refused mid-sale (the owner's 24-Sep
 * screenshot). Every write now takes a slot from a rolling one-minute
 * window first; when the window is full it WAITS for the oldest write to
 * age out instead of sending a request Google will refuse. The retry above
 * stays as the backstop. Cap = config.sheets.writesPerMinute (0 = off).
 */
const GOOGLE_WRITE_CAP = 60;   // Google's own per-user limit
const DEFAULT_WRITE_CAP = 50;  // room left for scripts / a draining old container
let _capWarned = '';
const _governor = {
  windowMs: 60 * 1000,
  stamps: [],            // send times of the writes inside the window
  gate: Promise.resolve(), // serialises slot acquisition across concurrent callers
  // A MONOTONIC clock: a wall-clock correction must not turn a one-minute
  // hold into "the size of the jump plus a minute".
  now: () => performance.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  /**
   * The cap in force: SHEETS_WRITES_PER_MINUTE, clamped to Google's 60
   * (anything above it removes the slack the governor exists to keep); a
   * value that is not a number falls back to the default rather than
   * silently switching the governor off. 0 = off, deliberately.
   */
  cap: () => {
    const raw = config.sheets ? config.sheets.writesPerMinute : undefined;
    const v = Number(raw);
    let cap;
    let note = '';
    if (raw === undefined || raw === null || raw === '' || !Number.isFinite(v) || v < 0) {
      cap = DEFAULT_WRITE_CAP;
      if (raw !== undefined && raw !== null && raw !== '') note = `SHEETS_WRITES_PER_MINUTE="${raw}" is not a number — using ${DEFAULT_WRITE_CAP}`;
    } else if (v > GOOGLE_WRITE_CAP) {
      cap = GOOGLE_WRITE_CAP;
      note = `SHEETS_WRITES_PER_MINUTE=${v} is above Google's ${GOOGLE_WRITE_CAP}/min — clamped to ${GOOGLE_WRITE_CAP}`;
    } else {
      cap = v;
    }
    if (note && _capWarned !== note) { _capWarned = note; logger.warn(`[sheets] ${note}`); }
    return cap;
  },
};

/** Wait for a write slot inside the rolling window (no-op when the cap is 0). */
function acquireWriteSlot(label) {
  const cap = _governor.cap();
  if (!cap) return Promise.resolve();
  const turn = _governor.gate.then(async () => {
    for (;;) {
      const now = _governor.now();
      const stamps = _governor.stamps;
      while (stamps.length && now - stamps[0] >= _governor.windowMs) stamps.shift();
      if (stamps.length < cap) { stamps.push(now); return; }
      const wait = _governor.windowMs - (now - stamps[0]) + 50;
      logger.warn(`[${label}] Sheets write cap ${cap}/min reached — holding this write ${Math.ceil(wait / 1000)}s`);
      await _governor.sleep(wait);
    }
  });
  _governor.gate = turn.catch(() => {});
  return turn;
}

/**
 * A write wrapped in the governor AND the retry. The slot is taken inside
 * the retried function, so EVERY attempt — the first and each retry after
 * a 429 — is metered: a retry storm must not re-create the burst the
 * governor exists to prevent.
 */
async function governedWrite(fn, label, opts = {}) {
  return withRetry(async () => {
    await acquireWriteSlot(label);
    return fn();
  }, label, 'writes', opts);
}

async function getSheets() {
  if (sheets) return sheets;
  const creds = config.sheets.credentials;
  if (!creds || !config.sheets.sheetId) {
    throw new Error('GOOGLE_CREDENTIALS_JSON and GOOGLE_SHEET_ID must be set');
  }
  auth = new google.auth.GoogleAuth({
    credentials: creds,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const authClient = await auth.getClient();
  sheets = google.sheets({ version: 'v4', auth: authClient });
  return sheets;
}

const spreadsheetId = () => config.sheets.sheetId;

/* ── SEC-FI1: formula-injection guard ──────────────────────────────────────
 * Every write below uses valueInputOption 'USER_ENTERED', which is what makes
 * Sheets type dates and numbers correctly — but it also means a value that
 * STARTS with = + - @ is evaluated as a FORMULA. Free text typed into the bot
 * (customer names, notes, task titles, expense titles, warehouse names) lands
 * in cells verbatim, so "=IMPORTXML(...)" from any allow-listed user would be
 * live in the owner's spreadsheet — corrupting the cell at best, fetching an
 * attacker URL with sheet data at worst (CWE-1236).
 *
 * Nothing in this codebase writes a deliberate formula (verified repo-wide),
 * so neutralising the leading character cannot break a feature. The escape is
 * the leading apostrophe already proven in settingsRepository: Sheets strips
 * it on storage and marks the cell text, so reads come back unchanged.
 */

/** Leading characters Sheets treats as the start of a formula. */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

/**
 * SHEET-FIX-3 (owner audit, 14-Aug-2026) — an E.164 phone is TEXT.
 *
 * `+2348066725502` parses as a finite number, so the rule below waved it
 * through unescaped and `USER_ENTERED` stored the integer 2348066725502 —
 * the leading `+` destroyed on write. The owner's export proves it: nine
 * of eleven stored phones are bare integers, not one of them tappable,
 * and two lost a leading zero the same way.
 *
 * The owner's ruling ("append +234 for perfect integration with one-tap
 * call on any messenger") is only deliverable if the `+` survives, so an
 * E.164-shaped string is escaped to text. Deliberately narrow: `+` then
 * 6-15 digits and nothing else, which is a phone and never a quantity.
 */
const E164 = /^\+\d{6,15}$/;

/**
 * Neutralise a single cell value if — and only if — it is a string that
 * Sheets would evaluate as a formula, or an E.164 phone Sheets would
 * silently turn into a number.
 *
 * Deliberately NOT touched, so existing data keeps its exact typing:
 *  - non-strings (numbers/booleans/null) — never formulas;
 *  - plain numerics such as "-5" (a signed quantity stays a number);
 *  - values already apostrophe-escaped by a caller (settingsRepository).
 *
 * @param {*} v raw cell value
 * @returns {*} the value, apostrophe-escaped when it would evaluate or coerce
 */
function sanitizeCell(v) {
  if (typeof v !== 'string' || !v) return v;
  if (v[0] === "'") return v;
  if (E164.test(v)) return `'${v}`; // keep the + — see above
  if (!FORMULA_LEAD.test(v)) return v;
  if (Number.isFinite(Number(v))) return v; // "-5" stays numeric
  return `'${v}`;
}

/** Apply {@link sanitizeCell} across a rows-of-cells payload. */
function sanitizeRows(rows) {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => (Array.isArray(row) ? row.map(sanitizeCell) : row));
}

async function readRange(sheetName, range) {
  const s = await getSheets();
  return withRetry(async () => {
    const res = await s.spreadsheets.values.get({
      spreadsheetId: spreadsheetId(),
      range: `${sheetName}!${range}`,
    });
    return res.data.values || [];
  }, `readRange(${sheetName})`);
}

/**
 * ISC-1 (Phase 1a) — the same read with valueRenderOption 'UNFORMATTED_VALUE'.
 *
 * readRange hands back what a cell DISPLAYS, so a real date cell and a text
 * cell holding the same characters look identical: the text-vs-date TYPE
 * of a cell cannot be seen in a formatted read. Unformatted, a date cell
 * returns its serial NUMBER and a text cell a string — which is what the
 * Inventory audit needs before any date cell is rewritten. Same retry as
 * readRange; a read, so nothing to sanitise. readRange itself is unchanged.
 */
async function readRangeUnformatted(sheetName, range) {
  const s = await getSheets();
  return withRetry(async () => {
    const res = await s.spreadsheets.values.get({
      spreadsheetId: spreadsheetId(),
      range: `${sheetName}!${range}`,
      valueRenderOption: 'UNFORMATTED_VALUE',
    });
    return res.data.values || [];
  }, `readRangeUnformatted(${sheetName})`);
}

/**
 * SHEET-FIX-1 (owner audit, 14-Aug-2026) — append anchored at A1.
 *
 * `values.append` does not append "after the last row": it DETECTS a table
 * inside the range you give it and appends after THAT. The old range here
 * was `A:Z`, which let Sheets pick any table it found in those columns —
 * so when a sheet's header row was narrower than its data (Contacts: 7
 * headers over 12-wide rows, with a gap at H), detection latched onto the
 * previous row's trailing block and each append landed further right than
 * the last. Rows 3, 4, 5 of Contacts start at columns I, T and Z: four
 * real contacts sitting outside the A:L range every reader scans, which
 * is why an approved contact could not be found afterwards.
 *
 * `A1` is Google's documented anchor form: detection starts from A1, so
 * the table is always the one that begins in column A. Paired with the
 * header-width heal in schemaMapper (which removes the gap that confused
 * detection in the first place), the drift cannot start again.
 *
 * It also drops a silent 26-column ceiling: `A:Z` cannot address column
 * AA, and Inventory is already at 23 columns.
 */
async function appendRows(sheetName, rows, opts = {}) {
  const s = await getSheets();
  return governedWrite(async () => {
    await s.spreadsheets.values.append({
      spreadsheetId: spreadsheetId(),
      range: `${sheetName}!A1`,
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: sanitizeRows(rows) },
    });
    // `retry503: false` — the caller checks what landed before it sends the
    // rows again (inventoryRepository.appendBale, `confirm`).
  }, `appendRows(${sheetName})`, { retry503: opts.retry503 });
}

async function updateRange(sheetName, range, values) {
  const s = await getSheets();
  return governedWrite(async () => {
    await s.spreadsheets.values.update({
      spreadsheetId: spreadsheetId(),
      range: `${sheetName}!${range}`,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: sanitizeRows(values) },
    });
  }, `updateRange(${sheetName})`);
}

async function findRowIndex(sheetName, columnIndex, matchValue) {
  const rows = await readRange(sheetName, 'A:Z');
  for (let i = 0; i < rows.length; i++) {
    if (rows[i][columnIndex] === String(matchValue)) return i + 1;
  }
  return -1;
}

/**
 * BKP-2 — a tab as an A1 range for the raw reads below: the whole tab, or a
 * window of rows (`'AuditLog'!20001:30000`, every column). A quote inside a
 * title is doubled, as A1 notation requires.
 */
function tabRange(name, fromRow, toRow) {
  const quoted = `'${String(name).replace(/'/g, "''")}'`;
  return fromRow && toRow ? `${quoted}!${fromRow}:${toRow}` : quoted;
}

/**
 * BKP-2 — several ranges in ONE request (`values.batchGet`), for the offsite
 * backup. Numbers come back as numbers (UNFORMATTED_VALUE) and a date cell
 * as the text it DISPLAYS (FORMATTED_STRING) — so `28.5` is not rounded by a
 * column format and a container label stored as a date still reads `Mar26`.
 * Values only: formulas and formatting are not carried.
 * @param {string[]} ranges A1 ranges (see tabRange)
 * @returns {Promise<Array<Array<Array>>>} one rows array per range, in order
 */
async function readRangesRaw(ranges) {
  const list = (Array.isArray(ranges) ? ranges : []).filter(Boolean);
  if (!list.length) return [];
  const s = await getSheets();
  return withRetry(async () => {
    const res = await s.spreadsheets.values.batchGet({
      spreadsheetId: spreadsheetId(),
      ranges: list,
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'FORMATTED_STRING',
    });
    const got = (res.data && res.data.valueRanges) || [];
    return list.map((_, i) => (got[i] && got[i].values) || []);
  }, 'readRangesRaw');
}

/**
 * BKP-2 — every tab with the size of its GRID (allocated rows × columns —
 * an upper bound on what it holds), so a caller can plan its reads before
 * pulling any values.
 * `id` is the tab's own id as it is NOW (TAG-1: a whole-tab write goes by it).
 * @returns {Promise<Array<{name: string, id: number, rows: number, cols: number}>>}
 */
async function getSheetGrid() {
  const s = await getSheets();
  return withRetry(async () => {
    const res = await s.spreadsheets.get({
      spreadsheetId: spreadsheetId(),
      fields: 'sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))',
    });
    return (res.data.sheets || []).map((sh) => ({
      name: sh.properties.title,
      id: sh.properties.sheetId,
      rows: Number(sh.properties.gridProperties && sh.properties.gridProperties.rowCount) || 0,
      cols: Number(sh.properties.gridProperties && sh.properties.gridProperties.columnCount) || 0,
    }));
  }, 'getSheetGrid');
}

async function getSheetNames() {
  const s = await getSheets();
  return withRetry(async () => {
    const res = await s.spreadsheets.get({ spreadsheetId: spreadsheetId(), fields: 'sheets.properties.title' });
    return (res.data.sheets || []).map((s) => s.properties.title);
  }, 'getSheetNames');
}

async function batchUpdateRanges(sheetName, updates) {
  const s = await getSheets();
  const data = updates.map((u) => ({
    range: `${sheetName}!${u.range}`,
    values: sanitizeRows(u.values),
  }));
  return governedWrite(async () => {
    await s.spreadsheets.values.batchUpdate({
      spreadsheetId: spreadsheetId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data },
    });
  }, `batchUpdate(${sheetName})`);
}

/** The numeric id of every tab, read once: a tab keeps its id for as long as it exists. */
let _sheetIds = null;
async function sheetIdOf(title) {
  if (!_sheetIds || !_sheetIds.has(title)) {
    const s = await getSheets();
    _sheetIds = await withRetry(async () => {
      const res = await s.spreadsheets.get({ spreadsheetId: spreadsheetId(), fields: 'sheets.properties(sheetId,title)' });
      return new Map((res.data.sheets || []).map((sh) => [sh.properties.title, sh.properties.sheetId]));
    }, 'sheetIds');
  }
  if (!_sheetIds.has(title)) throw new Error(`The sheet "${title}" was not found in the workbook.`);
  return _sheetIds.get(title);
}

/** One cell as Google stores it, typed explicitly: nothing is parsed, so nothing can become a number, a date or a formula. */
function exactCell(v) {
  if (v === null || v === undefined || v === '') return {};
  if (typeof v === 'number') return Number.isFinite(v) ? { userEnteredValue: { numberValue: v } } : {};
  if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } };
  return { userEnteredValue: { stringValue: String(v) } };
}

/**
 * CAT-E1 (04-Dec-2026) — several writes, to one sheet or to several, as ONE
 * request: ALL of it is written, or NONE of it. (Google applies a
 * `spreadsheets.batchUpdate` as a whole: if one of its requests fails, none
 * of the changes is written.)
 *
 * For a change that must never be half done: rows added to one sheet,
 * numbers changed on another and a mark on a third, together.
 *
 * Every cell is stored exactly as given: a string is text (a code such as
 * 0746 or 10/11, a name, a day: never re-typed into a number, a date or a
 * formula), a number is a number, '' or null leaves the cell empty.
 *
 * Sent ONCE when Google answers 503: that answer does not say whether the
 * request was applied, and applying it twice would add the rows twice. So a
 * caller puts a mark of its own in the same request and, on an error, reads
 * the mark back to learn whether it landed. A quota refusal (nothing was
 * written) is retried as for every other write.
 *
 * @param {Array<{sheet: string, append: Array<Array>}|{sheet: string, row: number, col: number, values: Array<Array>}|null>} ops
 *   `append`: rows added after the last row of that sheet that holds data;
 *   `row` / `col` (1-based) + `values`: cells written from that top-left cell.
 */
async function atomicWrite(ops) {
  const list = (ops || []).filter(Boolean);
  const requests = [];
  for (const op of list) {
    const rows = (op.append || op.values || []).map((cells) => ({ values: (cells || []).map(exactCell) }));
    if (!rows.length) continue;
    const sheetId = await sheetIdOf(op.sheet);
    if (op.append) {
      requests.push({ appendCells: { sheetId, rows, fields: 'userEnteredValue' } });
    } else {
      if (!(Number.isInteger(op.row) && op.row >= 1 && Number.isInteger(op.col) && op.col >= 1)) {
        throw new Error('atomicWrite: a cell write needs a row and a column (1-based).');
      }
      requests.push({ updateCells: { start: { sheetId, rowIndex: op.row - 1, columnIndex: op.col - 1 }, rows, fields: 'userEnteredValue' } });
    }
  }
  if (!requests.length) return;
  const s = await getSheets();
  try {
    await governedWrite(async () => {
      await s.spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests } });
    }, 'atomicWrite', { retry503: false });
  } catch (e) {
    _sheetIds = null; // a tab deleted and made again has a new id: read them afresh next time
    throw e;
  }
}

/**
 * TAG-1 (01-Jan-2027) — a WHOLE tab rewritten from cell A1 as ONE request:
 * the tab then holds exactly `rows`, or (when Google refuses the request)
 * exactly what it held before. For a tab that is a COPY of something kept
 * elsewhere (the ShopTags snapshot of the database). NEVER for a tab that is
 * itself the record: every value on the tab that is not in `rows` is erased.
 *
 * One `spreadsheets.batchUpdate`, its requests applied in order:
 *   - the grid is grown first when `rows` is longer or wider than the tab's
 *     allocated grid (`appendDimension`);
 *   - one `updateCells` over the WHOLE grid. Google clears every cell of the
 *     range that `rows` does not cover, so the old tail of a tab that got
 *     shorter goes away in the same request, with no blank rows sent.
 * Only values are written (`fields: 'userEnteredValue'`): formats, widths
 * and frozen rows stay. Every cell is stored exactly as given, as for
 * atomicWrite: a string is text (`T-0042`, an id, a day: never a number, a
 * date or a formula), '' or null leaves the cell empty.
 *
 * Sent ONCE when Google answers 503 (that answer does not say whether the
 * request was applied, and the requests were worked out from the grid as it
 * was read): the caller sends the whole tab again later, which is harmless.
 * A quota refusal (nothing was written) is retried as for every other write.
 *
 * The tab is found by its NAME in the very read that gives its size, never by an id kept from
 * before: a tab that was renamed (or whose name another tab took) in the meantime would be erased.
 *
 * @param {string} sheet the tab's title (it must exist)
 * @param {Array<Array>} rows every row of the tab; row 1 is the header
 * @returns {Promise<{rows: number, grew: number}>} rows written, and rows added to the grid
 */
async function replaceTab(sheet, rows) {
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error('replaceTab: rows must be a non-empty array of arrays (row 1 is the header).');
  }
  let width = 0;
  for (let i = 0; i < rows.length; i += 1) {
    if (!Array.isArray(rows[i])) throw new Error('replaceTab: rows must be a non-empty array of arrays (row 1 is the header).');
    width = Math.max(width, rows[i].length);
  }
  if (!rows[0].some((v) => v !== null && v !== undefined && String(v).trim() !== '')) {
    throw new Error('replaceTab: row 1 is the header and must name at least one column.');
  }
  const grid = (await getSheetGrid()).find((g) => g.name === sheet);
  if (!grid || !Number.isInteger(grid.id)) throw new Error(`The sheet "${sheet}" was not found in the workbook.`);
  const sheetId = grid.id;
  const growRows = Math.max(0, rows.length - grid.rows);
  const growCols = Math.max(0, width - grid.cols);
  const requests = [];
  if (growRows) requests.push({ appendDimension: { sheetId, dimension: 'ROWS', length: growRows } });
  if (growCols) requests.push({ appendDimension: { sheetId, dimension: 'COLUMNS', length: growCols } });
  requests.push({
    updateCells: {
      range: {
        sheetId,
        startRowIndex: 0,
        endRowIndex: grid.rows + growRows,
        startColumnIndex: 0,
        endColumnIndex: grid.cols + growCols,
      },
      rows: rows.map((cells) => ({ values: Array.from(cells, (v) => exactCell(v)) })),
      fields: 'userEnteredValue',
    },
  });
  const s = await getSheets();
  await governedWrite(async () => {
    await s.spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests } });
  }, 'replaceTab', { retry503: false });
  return { rows: rows.length, grew: growRows };
}

async function addSheet(title) {
  const s = await getSheets();
  return governedWrite(async () => {
    await s.spreadsheets.batchUpdate({
      spreadsheetId: spreadsheetId(),
      requestBody: { requests: [{ addSheet: { properties: { title } } }] },
    });
  }, `addSheet(${title})`);
}

/**
 * 1-indexed column number → A1-notation column letter (1→A, 26→Z, 27→AA).
 * Canonical home for the helper previously copy-pasted in per-sheet repos
 * and schemaMapper.
 */
function columnLetter(n) {
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

module.exports = {
  getSheets,
  spreadsheetId,
  readRange,
  readRangeUnformatted,
  readRangesRaw,
  tabRange,
  getSheetGrid,
  appendRows,
  updateRange,
  findRowIndex,
  batchUpdateRanges,
  atomicWrite, wasRefused,
  replaceTab,
  getSheetNames,
  addSheet,
  columnLetter,
  // Exported for unit tests only — writes are already guarded / governed.
  _internals: { exactCell, sanitizeCell, sanitizeRows, isQuotaError, isRetryableError, withRetry, governedWrite, acquireWriteSlot, governor: _governor, quotaExhaustedError, GOOGLE_WRITE_CAP, DEFAULT_WRITE_CAP },
};
