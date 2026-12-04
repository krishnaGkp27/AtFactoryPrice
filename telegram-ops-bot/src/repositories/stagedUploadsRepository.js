'use strict';

/**
 * STG-1 (04-Dec-2026) — `staged_uploads` (Postgres, migration 006): the rows
 * of a whole-container upload while its request waits for the second admin.
 *
 * A container is too large for the ApprovalQueue cell, so between ✅ Submit
 * and ✅ Approve its rows wait outside the request. They used to wait in a
 * file on the bot's own disk only, and every deploy replaces that disk: a
 * restart between the two taps lost the container (03-Dec-2026). The same
 * payload is now kept here as well, keyed by its SHA-256 — the fingerprint
 * the request already carries (`stagedSha256`).
 *
 * A working copy, never a business record: it is deleted when the container
 * lands, pruned by age, and left out of the offsite backup. Operational
 * state belongs in Postgres, never in a sheet (rule 5b).
 *
 * Without Postgres every function is a quiet no-op (false / null / 0): the
 * upload then waits in the file alone, exactly as it did before.
 * A database ERROR is thrown to the caller, which decides what it means
 * (at Submit: carry on with the file; at Approve: ask to tap again).
 */

const pool = require('../db/postgresPool');

/** Days a staged payload is kept when nothing ever lands or prunes it. */
const RETAIN_DAYS = 30;

const SHA = /^[0-9a-f]{64}$/;

function key(sha256) {
  const k = String(sha256 || '').trim().toLowerCase();
  return SHA.test(k) ? k : '';
}

/**
 * Keep one staged payload. Staging the same content again (the same file
 * sent a second time) refreshes its age instead of adding a row.
 * @param {{sha256: string, payload: string, rowCount?: number}} p
 * @returns {Promise<boolean>} true when the database holds it now
 */
async function save({ sha256, payload, rowCount = 0 }) {
  if (!pool.isEnabled()) return false;
  const k = key(sha256);
  if (!k || typeof payload !== 'string' || !payload) return false;
  await pool.query(
    `INSERT INTO staged_uploads (sha256, row_count, payload)
     VALUES ($1, $2, $3)
     ON CONFLICT (sha256) DO UPDATE
       SET payload = EXCLUDED.payload, row_count = EXCLUDED.row_count, created_at = now()`,
    [k, Math.max(0, parseInt(rowCount, 10) || 0), payload]);
  return true;
}

/**
 * The payload kept under a fingerprint.
 * @param {string} sha256
 * @returns {Promise<string|null>} null when there is none (or no Postgres)
 */
async function load(sha256) {
  if (!pool.isEnabled()) return null;
  const k = key(sha256);
  if (!k) return null;
  const res = await pool.query('SELECT payload FROM staged_uploads WHERE sha256 = $1', [k]);
  const row = res && res.rows && res.rows[0];
  return row && typeof row.payload === 'string' ? row.payload : null;
}

/**
 * Drop one staged payload (its container is in the sheet).
 * @param {string} sha256
 * @returns {Promise<boolean>} true when a row was deleted
 */
async function remove(sha256) {
  if (!pool.isEnabled()) return false;
  const k = key(sha256);
  if (!k) return false;
  const res = await pool.query('DELETE FROM staged_uploads WHERE sha256 = $1', [k]);
  return Boolean(res && res.rowCount);
}

/**
 * Drop every payload older than `days` (an upload nobody approved).
 * @param {number} [days]
 * @returns {Promise<number>} rows deleted
 */
async function prune(days = RETAIN_DAYS) {
  if (!pool.isEnabled()) return 0;
  const d = Math.max(1, parseInt(days, 10) || RETAIN_DAYS);
  const res = await pool.query(
    "DELETE FROM staged_uploads WHERE created_at < now() - ($1 || ' days')::interval", [String(d)]);
  return (res && res.rowCount) || 0;
}

module.exports = { save, load, remove, prune, RETAIN_DAYS, _internals: { key } };
