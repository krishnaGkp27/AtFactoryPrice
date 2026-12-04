'use strict';

/**
 * PWK-1 — `photo_work` (Postgres, migration 007): one row per assignment
 * of designs to photograph. Operational state, never a sheet (rule 5b).
 *
 * Without Postgres (tests, a local run) the same rows live in memory with
 * the same API, so every screen and the scheduler behave the same.
 *
 * Row shape (both stores):
 *   { id, assigneeId, assignedBy, designs: string[], intervalMin, status,
 *     createdAt, lastSentAt, nextDueAt, sentCount, cardChatId,
 *     cardMessageId, endedAt, endedBy }
 * Times are ISO strings (or null).
 */

const pool = require('../db/postgresPool');

/** camelCase field → column, for the fields update() may change. */
const COLUMNS = {
  assignedBy: 'assigned_by',
  designs: 'designs',
  intervalMin: 'interval_min',
  status: 'status',
  lastSentAt: 'last_sent_at',
  nextDueAt: 'next_due_at',
  sentCount: 'sent_count',
  cardChatId: 'card_chat_id',
  cardMessageId: 'card_message_id',
  endedAt: 'ended_at',
  endedBy: 'ended_by',
};

/* ── the memory store ──────────────────────────────────────────────── */

let _rows = [];
let _nextId = 1;

function _reset() { _rows = []; _nextId = 1; }

const iso = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const copy = (r) => (r ? { ...r, designs: [...(r.designs || [])] } : null);

/** A Postgres row → the shared shape. */
function fromDb(r) {
  if (!r) return null;
  let designs = r.designs;
  if (typeof designs === 'string') { try { designs = JSON.parse(designs); } catch (_) { designs = []; } }
  return {
    id: Number(r.id),
    assigneeId: String(r.assignee_id),
    assignedBy: String(r.assigned_by),
    designs: Array.isArray(designs) ? designs.map(String) : [],
    intervalMin: Number(r.interval_min) || 0,
    status: String(r.status),
    createdAt: iso(r.created_at),
    lastSentAt: iso(r.last_sent_at),
    nextDueAt: iso(r.next_due_at),
    sentCount: Number(r.sent_count) || 0,
    cardChatId: r.card_chat_id === null || r.card_chat_id === undefined ? null : String(r.card_chat_id),
    cardMessageId: r.card_message_id === null || r.card_message_id === undefined ? null : Number(r.card_message_id),
    endedAt: iso(r.ended_at),
    endedBy: r.ended_by === null || r.ended_by === undefined ? null : String(r.ended_by),
  };
}

/** A value as the column wants it. */
function toDb(field, v) {
  if (field === 'designs') return JSON.stringify((v || []).map(String));
  if (['lastSentAt', 'nextDueAt', 'endedAt'].includes(field)) return iso(v);
  if (field === 'intervalMin' || field === 'sentCount') return Number(v) || 0;
  if (field === 'cardMessageId') return v === null || v === undefined ? null : Number(v);
  return v === null || v === undefined ? null : String(v);
}

/* ── the API ───────────────────────────────────────────────────────── */

/**
 * Create an ACTIVE assignment.
 * @param {{assigneeId, assignedBy, designs: string[], intervalMin: number, now?: Date}} a
 * @returns {Promise<object>} the row
 */
async function create({ assigneeId, assignedBy, designs = [], intervalMin = 0, now } = {}) {
  const createdAt = iso(now || new Date());
  if (pool.isEnabled()) {
    const res = await pool.query(
      `INSERT INTO photo_work (assignee_id, assigned_by, designs, interval_min, status, created_at)
       VALUES ($1, $2, $3::jsonb, $4, 'active', $5) RETURNING *`,
      [String(assigneeId), String(assignedBy), JSON.stringify(designs.map(String)), Number(intervalMin) || 0, createdAt]);
    return fromDb(res && res.rows && res.rows[0]);
  }
  const row = {
    id: _nextId++,
    assigneeId: String(assigneeId),
    assignedBy: String(assignedBy),
    designs: designs.map(String),
    intervalMin: Number(intervalMin) || 0,
    status: 'active',
    createdAt,
    lastSentAt: null,
    nextDueAt: null,
    sentCount: 0,
    cardChatId: null,
    cardMessageId: null,
    endedAt: null,
    endedBy: null,
  };
  _rows.push(row);
  return copy(row);
}

/**
 * Change some fields of one assignment.
 *
 * `ifActive` changes the row only while it is still `active` (in Postgres
 * `… WHERE id = $1 AND status = 'active'`), so of two hands ending or
 * claiming one assignment at once only one gets the row back.
 * `ifLastSentAt` (present = checked; null = never sent) changes the row only
 * while its last_sent_at is still that value: the claim of one reminder.
 * @param {number} id  @param {object} patch fields of the row shape
 * @param {{ifActive?: boolean, ifLastSentAt?: string|null}} [cond]
 * @returns {Promise<object|null>} the row after the change, null when unknown
 *   or when a condition did not hold (nothing was changed then)
 */
async function update(id, patch = {}, cond = {}) {
  const fields = Object.keys(patch || {}).filter((k) => COLUMNS[k]);
  const c = cond || {};
  const checkSent = Object.prototype.hasOwnProperty.call(c, 'ifLastSentAt');
  if (pool.isEnabled()) {
    if (!fields.length && !c.ifActive && !checkSent) return getById(id);
    const params = [Number(id), ...fields.map((f) => toDb(f, patch[f]))];
    const sets = fields.map((f, i) => `${COLUMNS[f]} = $${i + 2}${f === 'designs' ? '::jsonb' : ''}`);
    if (!sets.length) sets.push('status = status');
    let where = 'id = $1';
    if (c.ifActive) where += " AND status = 'active'";
    if (checkSent) {
      params.push(iso(c.ifLastSentAt));
      where += ` AND last_sent_at IS NOT DISTINCT FROM $${params.length}::timestamptz`;
    }
    const res = await pool.query(
      `UPDATE photo_work SET ${sets.join(', ')} WHERE ${where} RETURNING *`, params);
    return fromDb(res && res.rows && res.rows[0]);
  }
  const row = _rows.find((r) => r.id === Number(id));
  if (!row) return null;
  if (c.ifActive && row.status !== 'active') return null;
  if (checkSent && iso(row.lastSentAt) !== iso(c.ifLastSentAt)) return null;
  for (const f of fields) {
    const v = patch[f];
    if (f === 'designs') row.designs = (v || []).map(String);
    else if (['lastSentAt', 'nextDueAt', 'endedAt'].includes(f)) row[f] = iso(v);
    else if (f === 'intervalMin' || f === 'sentCount') row[f] = Number(v) || 0;
    else if (f === 'cardMessageId') row[f] = v === null || v === undefined ? null : Number(v);
    else row[f] = v === null || v === undefined ? null : String(v);
  }
  return copy(row);
}

/** The person's live (active) assignment, or null. */
async function getActiveFor(assigneeId) {
  if (pool.isEnabled()) {
    const res = await pool.query(
      "SELECT * FROM photo_work WHERE assignee_id = $1 AND status = 'active' ORDER BY id DESC LIMIT 1",
      [String(assigneeId)]);
    return fromDb(res && res.rows && res.rows[0]);
  }
  const rows = _rows.filter((r) => r.assigneeId === String(assigneeId) && r.status === 'active');
  return copy(rows[rows.length - 1]) || null;
}

/** Every active assignment, oldest first. */
async function listActive() {
  if (pool.isEnabled()) {
    const res = await pool.query("SELECT * FROM photo_work WHERE status = 'active' ORDER BY id ASC");
    return ((res && res.rows) || []).map(fromDb);
  }
  return _rows.filter((r) => r.status === 'active').map(copy);
}

/** One assignment by id, whatever its status, or null. */
async function getById(id) {
  const n = Number(id);
  if (!Number.isInteger(n)) return null;
  if (pool.isEnabled()) {
    const res = await pool.query('SELECT * FROM photo_work WHERE id = $1', [n]);
    return fromDb(res && res.rows && res.rows[0]);
  }
  return copy(_rows.find((r) => r.id === n)) || null;
}

module.exports = { create, update, getActiveFor, listActive, getById, _reset, _internals: { fromDb, toDb } };
