'use strict';

/**
 * STG-1 (04-Dec-2026) — where the rows of a whole-container upload wait
 * between ✅ Submit and the second admin's ✅ Approve.
 *
 * A container (thousands of than rows) cannot ride inside the ApprovalQueue
 * cell, so the request carries a fingerprint and the rows wait outside it
 * (PL-1). Until now they waited in ONE place, a file on the bot's own disk —
 * and every deploy replaces that disk, so a restart between the two taps
 * lost the container and the approval could only answer "re-upload"
 * (03-Dec-2026, a deploy landed while a 730-bale container waited).
 *
 * Now they wait in TWO places: the same file, and Postgres
 * (`staged_uploads`, keyed by the payload's SHA-256). Approve reads the file
 * first — exactly as before — and falls back to the database copy when the
 * file is gone or fails its check. Either copy is used only when its bytes
 * hash to the fingerprint on the request, so nothing unverified is ever
 * written to the stock sheet.
 *
 * Nothing changes without Postgres, or when the database cannot be written
 * at Submit: the upload waits in the file alone, as it always did.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const repo = require('../repositories/stagedUploadsRepository');
const pool = require('../db/postgresPool');
const logger = require('../utils/logger');

/** The bot's own staging folder (wiped by every deploy). */
const DIR = path.join(__dirname, '../../data/uploads');

function fingerprint(payload) {
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Keep the rows of one upload until its request is decided.
 * @param {Array<object>} rows  the validated than rows, as the executor will write them
 * @param {{dir?: string}} [opts]  `dir` is a test seam
 * @returns {Promise<{path: string, sha256: string, count: number, onDisk: boolean, inDb: boolean, dbOn: boolean}>}
 *   `path` and `sha256` go on the request. `dbOn` = the bot has a database at
 *   all, so `dbOn && !inDb` means the save was tried and failed.
 *   Throws only when NEITHER copy could be kept.
 */
async function stage(rows, { dir = DIR } = {}) {
  const payload = JSON.stringify(rows);
  const sha = fingerprint(payload);
  const stagedPath = path.join(dir, `pl-${sha.slice(0, 16)}.json`);

  let onDisk = false;
  let fileError = null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(stagedPath, payload);
    onDisk = true;
  } catch (e) {
    fileError = e;
  }

  let inDb = false;
  try {
    inDb = await repo.save({ sha256: sha, payload, rowCount: rows.length });
  } catch (e) {
    logger.warn(`stagedRows: the database copy of ${sha.slice(0, 16)} was not saved (${e.message}); the upload waits in the file only`);
  }

  if (!onDisk && !inDb) throw fileError || new Error('the staged rows could not be kept');
  if (!onDisk) {
    logger.warn(`stagedRows: the file copy of ${sha.slice(0, 16)} was not written (${fileError.message}); the upload waits in the database only`);
  }
  if (inDb) {
    // Uploads nobody ever approved: swept whenever a new one is staged.
    try { await repo.prune(); } catch (e) { logger.warn(`stagedRows: prune failed: ${e.message}`); }
  }
  return { path: stagedPath, sha256: sha, count: rows.length, onDisk, inDb, dbOn: pool.isEnabled() };
}

/** One copy's bytes → rows, checked against the fingerprint the request carries. */
function parse(payload, want) {
  if (want && fingerprint(payload) !== want) return { ok: false, reason: 'integrity' };
  let rows;
  try { rows = JSON.parse(payload); } catch (_) { return { ok: false, reason: 'corrupted' }; }
  if (!Array.isArray(rows)) return { ok: false, reason: 'corrupted' };
  return { ok: true, rows };
}

/**
 * The staged rows of a request.
 * @param {{balesStagedPath?: string, stagedSha256?: string}} aj  the request's actionJSON
 * @returns {Promise<{ok: true, rows: Array<object>, from: 'file'|'database'}
 *   | {ok: false, reason: 'gone'|'integrity'|'corrupted'|'unreadable', detail?: string}>}
 *   `gone` = no copy anywhere; `integrity` / `corrupted` = a copy exists and
 *   fails its check; `unreadable` = the file is not usable and the database
 *   could not be asked right now (worth another tap).
 */
async function read(aj) {
  const want = String((aj && aj.stagedSha256) || '').trim().toLowerCase();
  const stagedPath = aj && aj.balesStagedPath;

  let reason = 'gone';
  if (stagedPath) {
    let payload = null;
    try { payload = fs.readFileSync(stagedPath, 'utf8'); } catch (_) { /* gone: a deploy wiped the disk */ }
    if (payload != null) {
      const res = parse(payload, want);
      if (res.ok) return { ok: true, rows: res.rows, from: 'file' };
      reason = res.reason;
    }
  }

  if (want) {
    let payload;
    try {
      payload = await repo.load(want);
    } catch (e) {
      return { ok: false, reason: 'unreadable', detail: String((e && e.message) || e).slice(0, 120) };
    }
    if (payload != null) {
      const res = parse(payload, want);
      if (res.ok) return { ok: true, rows: res.rows, from: 'database' };
      logger.warn(`stagedRows: the database copy of ${want.slice(0, 16)} failed its check (${res.reason})`);
      if (reason === 'gone') reason = res.reason;
    }
  }
  return { ok: false, reason };
}

/**
 * What the approving admin is told when the rows cannot be used. The three
 * "re-upload" sentences are the executor's own, unchanged since PL-1.
 * @param {{reason: string, detail?: string}} res  a failed {@link read}
 * @returns {string}
 */
function failureMessage(res) {
  const reason = res && res.reason;
  if (reason === 'unreadable') {
    return `Nothing was added: the waiting rows of this container could not be read right now (${(res && res.detail) || 'the database did not answer'}).`
      + ' Tap ✅ Approve again in a minute, from 🛂 Approvals.';
  }
  if (reason === 'integrity') return 'Staged container file failed integrity check. Please re-upload the packing list and submit again.';
  if (reason === 'corrupted') return 'Staged container file is corrupted. Please re-upload the packing list and submit again.';
  return 'Staged container file is gone (bot restarted since submission). Please re-upload the packing list and submit again.';
}

/**
 * The container is in the sheet: drop both copies. Best-effort — a copy
 * left behind is harmless (the file goes with the next deploy, the database
 * row with the age sweep).
 * @param {{balesStagedPath?: string, stagedSha256?: string}} aj
 */
async function drop(aj) {
  if (aj && aj.balesStagedPath) {
    try { fs.unlinkSync(aj.balesStagedPath); } catch (_) { /* already gone */ }
  }
  if (aj && aj.stagedSha256) {
    try { await repo.remove(aj.stagedSha256); } catch (e) { logger.warn(`stagedRows: the database copy was not removed: ${e.message}`); }
  }
}

module.exports = { stage, read, drop, failureMessage, fingerprint, DIR };
