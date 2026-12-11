'use strict';

/**
 * DRV-1 (11-Dec-2026) — read-only Google Drive for 📥 Photos from Drive
 * (specs/DRV-1_PHOTOS_FROM_DRIVE.md §7, D4).
 *
 * The bot reads ONE folder with its own service account (the credentials the
 * Sheets client already uses, GOOGLE_CREDENTIALS_JSON) and the scope
 * `drive.readonly`: it can list a folder shared with that account and
 * download a picture from it, nothing else. It never writes, moves, shares or
 * deletes. (driveClient.js is the separate WRITE client of the archive, scope
 * drive.file.)
 *
 * Every failure throws an Error carrying `.kind`:
 *   not_configured — no credentials on this bot;
 *   no_access      — Google refused the account (403);
 *   not_found      — Google does not know the id (404). Google answers 404
 *                    ALSO for a folder that exists but is not shared with the
 *                    account, so explain() words the two the same way;
 *   not_folder     — the id is a file, not a folder;
 *   too_large      — a download over the size cap;
 *   other          — anything else (network, quota, an unreadable answer).
 * A failed read is never an empty folder.
 */

const { google } = require('googleapis');
const config = require('../config');
const logger = require('../utils/logger');

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
/** The most files one listing returns; more → `truncated: true`. */
const MAX_FILES = 1000;
/** The default download cap (25 MB), the same as drivePhotos.MAX_BYTES. */
const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

/** A Drive id: letters, digits, `-` and `_`. Also guards the list query. */
const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;
/**
 * A bare id TYPED on its own (review R6): at least 20 characters, so a word
 * such as `my-folder-name` is not sent to Google as an id. (Drive folder ids
 * are 25 characters and more; an id inside a link keeps ID_RE.)
 */
const BARE_ID_RE = /^[A-Za-z0-9_-]{20,200}$/;
/** Every Drive call is bounded (review R2): a call that does not answer ends. */
const CALL_TIMEOUT_MS = 60 * 1000;
/**
 * The timeout above bounds the wait for Google's answer to START. The body of
 * a download is bounded too (last check P1): no bytes for BODY_IDLE_MS, or
 * not finished after BODY_TOTAL_MS, ends it.
 */
const BODY_IDLE_MS = 60 * 1000;
const BODY_TOTAL_MS = 180 * 1000;

let _drive = null;
let _testDrive = null;

/**
 * An Error with a `.kind` (see the file header).
 * @param {string} kind
 * @param {string} message
 * @param {Error} [cause]
 */
function driveError(kind, message, cause) {
  const e = new Error(message);
  e.kind = kind;
  if (cause) e.cause = cause;
  return e;
}

/** The configured service-account credentials, or null. Never throws. */
function credentials() {
  try {
    const c = config.sheets && config.sheets.credentials;
    return c && typeof c === 'object' ? c : null;
  } catch (_) {
    return null;
  }
}

/**
 * The bot's Google account (the service account's `client_email`) — the
 * address a folder must be shared with, view only. '' when not configured.
 * Never throws.
 * @returns {string}
 */
function accountEmail() {
  const c = credentials();
  return c && typeof c.client_email === 'string' ? c.client_email.trim() : '';
}

/** The Drive client: the test fake when one is set, else one built once. */
function getDrive() {
  if (_testDrive) return _testDrive;
  if (_drive) return _drive;
  const creds = credentials();
  if (!creds) throw driveError('not_configured', 'GOOGLE_CREDENTIALS_JSON is not set: the bot has no Google account.');
  const auth = new google.auth.GoogleAuth({ credentials: creds, scopes: [SCOPE] });
  _drive = google.drive({ version: 'v3', auth });
  return _drive;
}

/** Turn a googleapis failure into a named error. */
function classify(err, what) {
  if (err && err.kind) return err;
  const status = Number(
    (err && err.code) || (err && err.status) || (err && err.response && err.response.status),
  );
  const reasons = [];
  const errs = (err && err.errors) || (err && err.response && err.response.data && err.response.data.error && err.response.data.error.errors) || [];
  for (const x of Array.isArray(errs) ? errs : []) if (x && x.reason) reasons.push(String(x.reason));
  const rateLimited = reasons.some((r) => /rateLimit|quota/i.test(r));
  const raw = err && err.message;
  // A failed STREAM request hands over the stream object as its message (review R3).
  const msg = typeof raw === 'string' && raw ? raw : 'unknown error';
  if (status === 404) return driveError('not_found', `${what}: not found (${msg})`, err);
  if (status === 403 && !rateLimited) return driveError('no_access', `${what}: access refused (${msg})`, err);
  if (status === 401) return driveError('no_access', `${what}: the bot's Google account was refused (${msg})`, err);
  return driveError('other', `${what}: ${msg}`, err);
}

/**
 * The folder id of a typed reference, or null. Accepts a bare id and the
 * usual links: `…/drive/folders/<id>`, `…/drive/u/0/folders/<id>`,
 * `…/open?id=<id>`, `…?id=<id>&…`, with or without a query string or
 * `https://`. A link to a file (`/file/d/…`), another site or anything else
 * is refused. A typed bare id must be at least 20 characters; `stored: true`
 * (the Settings cell the door itself wrote) takes any Drive id.
 * @param {string} text
 * @param {{stored?: boolean}} [opts]
 * @returns {string|null}
 */
function parseFolderRef(text, { stored = false } = {}) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  // A link at the end of a sentence, in brackets or with a word around it (review R6).
  const tokens = raw.split(/\s+/).map((t) => t.replace(/^[<(["']+/, '').replace(/[>.,;:!?)"'\]]+$/, '')).filter(Boolean);
  if (tokens.length === 1 && (stored ? ID_RE : BARE_ID_RE).test(tokens[0])) return tokens[0];
  for (const t of tokens) {
    const id = folderIdOfLink(t);
    if (id) return id;
  }
  return null;
}

/** The folder id of ONE link token, or null (a bare id is not a link). */
function folderIdOfLink(raw) {
  if (!/[./]/.test(raw)) return null;
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch (_) {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'drive.google.com' && host !== 'docs.google.com') return null;
  const m = url.pathname.match(/\/folders\/([^/?#]+)/);
  if (m) return ID_RE.test(m[1]) ? m[1] : null;
  if (/\/file\/d\//.test(url.pathname) || /\/document\/|\/spreadsheets\/|\/presentation\//.test(url.pathname)) return null;
  const id = url.searchParams.get('id');
  return id && ID_RE.test(id) ? id : null;
}

function checkId(id, what) {
  if (!ID_RE.test(String(id || ''))) throw driveError('not_found', `${what}: "${id}" is not a Drive id`);
}

/**
 * The folder's id and name. Throws a named error (see the file header);
 * `not_folder` when the id is a file.
 * @param {string} folderId
 * @returns {Promise<{id: string, name: string}>}
 */
async function folderInfo(folderId) {
  checkId(folderId, 'folder');
  const d = getDrive();
  let res;
  try {
    res = await d.files.get({ fileId: folderId, fields: 'id, name, mimeType, trashed', supportsAllDrives: true }, { timeout: CALL_TIMEOUT_MS });
  } catch (e) {
    throw classify(e, 'folder');
  }
  const f = (res && res.data) || {};
  if (!f.id) throw driveError('other', 'folder: Google sent an answer with no id');
  if (f.trashed) throw driveError('not_found', 'folder: it is in the trash');
  if (f.mimeType !== FOLDER_MIME) throw driveError('not_folder', `"${f.name || folderId}" is a file, not a folder`);
  return { id: String(f.id), name: String(f.name || '') };
}

/**
 * Every file directly inside the folder (all pages; trashed excluded;
 * shared drives included). Subfolders are not listed, only counted. At most
 * 1,000 files; more → `truncated: true`.
 * @param {string} folderId
 * @returns {Promise<{files: Array<{id, name, mimeType, size, modifiedTime}>, subfolders: number, truncated: boolean}>}
 */
async function listFolder(folderId) {
  checkId(folderId, 'folder');
  const d = getDrive();
  const files = [];
  let subfolders = 0;
  let truncated = false;
  let pageToken;
  const seenTokens = new Set();
  do {
    let res;
    try {
      res = await d.files.list({
        q: `'${folderId}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime)',
        pageSize: MAX_FILES,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      }, { timeout: CALL_TIMEOUT_MS });
    } catch (e) {
      throw classify(e, 'folder listing');
    }
    const data = (res && res.data) || {};
    if (!Array.isArray(data.files)) throw driveError('other', 'folder listing: Google sent an answer with no file list');
    for (const f of data.files) {
      if (!f || !f.id) continue;
      if (f.mimeType === FOLDER_MIME) { subfolders += 1; continue; }
      if (files.length >= MAX_FILES) { truncated = true; continue; }
      files.push({
        id: String(f.id),
        name: String(f.name || ''),
        mimeType: String(f.mimeType || ''),
        size: f.size === undefined || f.size === null ? null : Number(f.size),
        modifiedTime: String(f.modifiedTime || ''),
      });
    }
    pageToken = data.nextPageToken || undefined;
    if (pageToken && seenTokens.has(pageToken)) {
      throw driveError('other', 'folder listing: Google repeated a page');
    }
    if (pageToken) seenTokens.add(pageToken);
  } while (pageToken);
  return { files, subfolders, truncated };
}

/**
 * Read a media answer (stream, Buffer or ArrayBuffer) into a Buffer, stopping
 * past the cap. A stream that sends nothing for `idleMs`, or has not ended
 * after `totalMs`, is destroyed and rejected (kind `other`).
 */
async function collect(data, maxBytes, fileId, { idleMs = BODY_IDLE_MS, totalMs = BODY_TOTAL_MS } = {}) {
  const tooLarge = () => driveError('too_large', `file ${fileId}: larger than ${maxBytes} bytes`);
  if (data && typeof data.on === 'function' && typeof data.pipe === 'function') {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let done = false;
      let idle = null;
      const stop = (err) => {
        if (done) return;
        done = true;
        clearTimeout(idle);
        clearTimeout(overall);
        if (err && typeof data.destroy === 'function') data.destroy();
        if (err) reject(err);
      };
      const stalled = () => stop(driveError('other', `file ${fileId}: Google stopped sending the picture`));
      const overall = setTimeout(stalled, totalMs);
      const armIdle = () => { clearTimeout(idle); idle = setTimeout(stalled, idleMs); };
      armIdle();
      data.on('data', (chunk) => {
        if (done) return;
        armIdle();
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += b.length;
        if (total > maxBytes) {
          stop(tooLarge());
          return;
        }
        chunks.push(b);
      });
      data.on('error', (e) => { if (!done) { done = true; clearTimeout(idle); clearTimeout(overall); reject(classify(e, 'download')); } });
      data.on('end', () => { if (!done) { done = true; clearTimeout(idle); clearTimeout(overall); resolve(Buffer.concat(chunks)); } });
    });
  }
  let buf;
  if (Buffer.isBuffer(data)) buf = data;
  else if (data instanceof ArrayBuffer) buf = Buffer.from(data);
  else if (data && typeof data === 'object' && data.byteLength != null) buf = Buffer.from(data.buffer || data, data.byteOffset || 0, data.byteLength);
  else throw driveError('other', `file ${fileId}: Google sent no picture`);
  if (buf.length > maxBytes) throw tooLarge();
  return buf;
}

/**
 * The bytes of one Drive file. Refuses BEFORE downloading when Drive states a
 * size over the cap, and stops when the bytes received pass it.
 * @param {string} fileId
 * @param {{maxBytes?: number, idleMs?: number, totalMs?: number}} [opts]  default 25 MB,
 *   the body ended after 60 s with no bytes or 180 s in all
 * @returns {Promise<Buffer>}
 */
async function download(fileId, { maxBytes = DEFAULT_MAX_BYTES, idleMs = BODY_IDLE_MS, totalMs = BODY_TOTAL_MS } = {}) {
  checkId(fileId, 'file');
  const d = getDrive();
  let meta;
  try {
    meta = await d.files.get({ fileId, fields: 'id, size, mimeType', supportsAllDrives: true }, { timeout: CALL_TIMEOUT_MS });
  } catch (e) {
    throw classify(e, 'file');
  }
  const size = meta && meta.data && meta.data.size;
  if (size !== undefined && size !== null && size !== '' && Number(size) > maxBytes) {
    throw driveError('too_large', `file ${fileId}: ${size} bytes is over ${maxBytes}`);
  }
  let res;
  try {
    res = await d.files.get(
      { fileId, alt: 'media', supportsAllDrives: true },
      { responseType: 'stream', timeout: CALL_TIMEOUT_MS },
    );
  } catch (e) {
    // The media call runs only after the metadata read of the SAME file
    // succeeded, so a 403 here is a quota or rate limit (Google's JSON body
    // cannot be read from a stream answer), never "not shared" (review R3).
    if (Number((e && (e.status || e.code)) || (e && e.response && e.response.status)) === 403) {
      throw driveError('other', 'download: refused by Google (quota or rate limit)', e);
    }
    throw classify(e, 'download');
  }
  const buf = await collect(res && res.data, maxBytes, fileId, { idleMs, totalMs });
  logger.info(`driveReadClient: downloaded ${fileId} (${buf.length} bytes)`);
  return buf;
}

/**
 * One plain sentence for an admin, from a Drive error. The sharing advice
 * (with accountEmail()) is the caller's next line. `{ file: true }`: the
 * error is about ONE picture of a folder that opened, so it is never worded
 * as a folder problem (review D7 / B4).
 * @param {Error} err
 * @param {{file?: boolean}} [opts]
 * @returns {string}
 */
function explain(err, { file = false } = {}) {
  switch (err && err.kind) {
    case 'not_configured':
      return 'The bot has no Google account set up (GOOGLE_CREDENTIALS_JSON is missing on Railway).';
    case 'no_access':
    case 'not_found':
      if (file) return 'This picture is no longer in the folder, or the bot cannot open it.';
      return 'The folder was not found, or it is not shared with the bot\'s Google account.';
    case 'not_folder':
      return 'That link is a file, not a folder. Send the link of the folder.';
    case 'too_large':
      return 'The picture is larger than 25 MB.';
    default:
      return 'Google did not answer just now. Try again in a minute.';
  }
}

/**
 * TEST SEAM — use a fake Drive client (`{ files: { get, list } }`, the
 * googleapis shape) instead of building a real one. `null` resets.
 */
function _setDriveForTest(fakeDrive) {
  _testDrive = fakeDrive || null;
  if (!fakeDrive) _drive = null;
}

module.exports = {
  SCOPE,
  FOLDER_MIME,
  MAX_FILES,
  DEFAULT_MAX_BYTES,
  CALL_TIMEOUT_MS,
  BODY_IDLE_MS,
  BODY_TOTAL_MS,
  parseFolderRef,
  accountEmail,
  folderInfo,
  listFolder,
  download,
  explain,
  _setDriveForTest,
};
