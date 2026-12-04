'use strict';

/**
 * STK-PG — minimal versioned migrations (audit §1d prerequisite #3).
 *
 * The existing PG domains ship idempotent boot-DDL (`CREATE TABLE IF NOT
 * EXISTS`), which is fine for ADDING tables but structurally cannot evolve
 * one — a new column or constraint on an existing table has nowhere to
 * live. This runner is the smallest thing that can: an ordered list of
 * named steps, each applied exactly once, recorded in `schema_migrations`.
 *
 * Rules:
 *   - migrations are APPEND-ONLY: never edit or reorder a shipped step,
 *     add a new one (the id is the contract);
 *   - each step runs in its own transaction (withTransaction), so a failed
 *     step leaves the database at the previous version, recorded honestly;
 *   - no-op without DATABASE_URL, like every PG consumer.
 */

const pool = require('./postgresPool');
const logger = require('../utils/logger');

/** @type {Array<{id: string, sql: string}>} append-only, never reordered. */
const MIGRATIONS = [
  {
    id: '001_stock_events',
    sql: `
      CREATE TABLE IF NOT EXISTS stock_events (
        id             BIGSERIAL PRIMARY KEY,
        at             TIMESTAMPTZ NOT NULL DEFAULT now(),
        business_day   DATE,
        event          TEXT NOT NULL CHECK (event IN
          ('sale','return','correction','dispatch','receive','reject',
           'repair','intake','rename')),
        design         TEXT NOT NULL DEFAULT '',
        bale_no        TEXT NOT NULL DEFAULT '',
        container      TEXT NOT NULL DEFAULT '',
        shade          TEXT NOT NULL DEFAULT '',
        warehouse_from TEXT NOT NULL DEFAULT '',
        warehouse_to   TEXT NOT NULL DEFAULT '',
        thans          INTEGER NOT NULL DEFAULT 0 CHECK (thans >= 0),
        customer       TEXT NOT NULL DEFAULT '',
        authority      TEXT NOT NULL,
        approval_id    TEXT NOT NULL DEFAULT '',
        actor          TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS stock_events_day_idx
        ON stock_events (business_day);
      CREATE INDEX IF NOT EXISTS stock_events_bale_idx
        ON stock_events (design, bale_no, container);
      CREATE INDEX IF NOT EXISTS stock_events_event_idx
        ON stock_events (event);
    `,
  },
  {
    // PAY-2 — the reason behind every payment request, the payment event
    // trail and the (empty until seeded) phase-3 reason-code index. SQL is
    // the spec text verbatim (specs/PAY-2_PAYMENT_REASON.md §3). The owner's
    // storage ruling: this trail lives in Postgres, never on a sheet.
    id: '002_payment_reasons',
    sql: `
      CREATE TABLE IF NOT EXISTS payment_reason_codes (
        id SERIAL PRIMARY KEY, code TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT true, created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS payment_reasons (
        id BIGSERIAL PRIMARY KEY, payment_id TEXT NOT NULL,
        approval_request_id TEXT NOT NULL DEFAULT '',
        requester_id TEXT NOT NULL, requester_name TEXT NOT NULL DEFAULT '',
        payee_name TEXT NOT NULL DEFAULT '', payee_type TEXT NOT NULL DEFAULT '',
        amount_ngn NUMERIC(14,2) NOT NULL,
        reason_text TEXT NOT NULL, reason_key TEXT NOT NULL,
        reason_code_id INTEGER REFERENCES payment_reason_codes(id),
        raised_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS payment_reasons_requester_idx ON payment_reasons (requester_id, reason_key);
      CREATE INDEX IF NOT EXISTS payment_reasons_payment_idx   ON payment_reasons (payment_id);
      CREATE TABLE IF NOT EXISTS payment_events (
        id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(),
        payment_id TEXT NOT NULL, approval_request_id TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL CHECK (kind IN ('raised','signed','approved','finance_card_sent','reminder_sent','done','declined','rejected','notified')),
        actor_id TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '',
        chat_id TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '',
        detail JSONB NOT NULL DEFAULT '{}');
      CREATE INDEX IF NOT EXISTS payment_events_payment_idx ON payment_events (payment_id, kind);
    `,
  },
  {
    id: '003_transfers',
    // TRF-20 (6b/8) — the transfers table, pilot of the move off the sheet.
    // SHADOW at first (the sheet stays the truth); the partial unique index
    // is the one-open-row-per-load rule the Send guard enforces in code.
    sql: `
      CREATE TABLE IF NOT EXISTS transfers (
        id            BIGSERIAL PRIMARY KEY,
        ref           TEXT NOT NULL UNIQUE,
        idem_key      TEXT UNIQUE,
        from_wh       TEXT NOT NULL DEFAULT '',
        to_wh         TEXT NOT NULL DEFAULT '',
        lines         JSONB NOT NULL DEFAULT '[]'::jsonb,
        lines_hash    TEXT NOT NULL DEFAULT '',
        stage         TEXT NOT NULL CHECK (stage IN ('requested','admin_review','in_transit')),
        status        TEXT NOT NULL CHECK (status IN ('pending','received','declined','reverted')),
        requested_by  TEXT NOT NULL DEFAULT '',
        dispatcher    TEXT NOT NULL DEFAULT '',
        receiver      TEXT NOT NULL DEFAULT '',
        duplicate_of  TEXT,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        decided_at    TIMESTAMPTZ,
        decided_by    TEXT,
        action_json   JSONB NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE UNIQUE INDEX IF NOT EXISTS transfers_one_open_per_load
        ON transfers (from_wh, to_wh, lines_hash)
        WHERE status = 'pending' AND duplicate_of IS NULL;
      CREATE INDEX IF NOT EXISTS transfers_status_idx ON transfers (status, stage);
      CREATE TABLE IF NOT EXISTS transfer_events (
        id      BIGSERIAL PRIMARY KEY,
        ref     TEXT NOT NULL,
        at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        event   TEXT NOT NULL,
        actor   TEXT NOT NULL DEFAULT '',
        detail  JSONB NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE INDEX IF NOT EXISTS transfer_events_ref_idx ON transfer_events (ref, at);
    `,
  },
  {
    // AGT-1 (10-Nov-2026) — the agent data door. `app_logs` is the bot's own
    // console lines (the Railway log, kept where it can be read back);
    // `agent_keys` holds the SHA-256 of the read-only key an admin mints
    // from Telegram — the key itself is shown once and never stored.
    id: '004_agent_data_door',
    sql: `
      CREATE TABLE IF NOT EXISTS app_logs (
        id     BIGSERIAL PRIMARY KEY,
        ts     TIMESTAMPTZ NOT NULL DEFAULT now(),
        level  TEXT NOT NULL,
        msg    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS app_logs_ts_idx ON app_logs (ts);
      CREATE INDEX IF NOT EXISTS app_logs_level_ts_idx ON app_logs (level, ts);
      CREATE TABLE IF NOT EXISTS agent_keys (
        id            BIGSERIAL PRIMARY KEY,
        key_hash      TEXT NOT NULL UNIQUE,
        created_by    TEXT NOT NULL DEFAULT '',
        created_name  TEXT NOT NULL DEFAULT '',
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        revoked_at    TIMESTAMPTZ,
        revoked_by    TEXT,
        last_used_at  TIMESTAMPTZ,
        uses          INT NOT NULL DEFAULT 0
      );
    `,
  },
  {
    // BKP-2 (19-Nov-2026) — which scheduled job ran on which day. The bot
    // redeploys on every push, so "did today's backup already go out?"
    // cannot live in memory: without this row each restart would send it
    // again. Operational state — Postgres, never a sheet (rule 5b).
    id: '005_job_runs',
    sql: `
      CREATE TABLE IF NOT EXISTS job_runs (
        id          BIGSERIAL PRIMARY KEY,
        job         TEXT NOT NULL,
        day         DATE NOT NULL,
        status      TEXT NOT NULL,
        detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS job_runs_job_day_idx ON job_runs (job, day);
    `,
  },
  {
    // PWK-1 (04-Dec-2026) — 📷 Photo Work: who was given which designs to
    // photograph, how often they are reminded, and where their live card
    // sits. Operational state — Postgres, never a sheet (rule 5b). One live
    // assignment per person (the partial unique index). 006 stays reserved
    // for WA-1.
    id: '007_photo_work',
    sql: `
      CREATE TABLE IF NOT EXISTS photo_work (
        id               SERIAL PRIMARY KEY,
        assignee_id      TEXT NOT NULL,
        assigned_by      TEXT NOT NULL,
        designs          JSONB NOT NULL DEFAULT '[]'::jsonb,
        interval_min     INT NOT NULL DEFAULT 0,
        status           TEXT NOT NULL DEFAULT 'active',
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_sent_at     TIMESTAMPTZ,
        next_due_at      TIMESTAMPTZ,
        sent_count       INT NOT NULL DEFAULT 0,
        card_chat_id     TEXT,
        card_message_id  BIGINT,
        ended_at         TIMESTAMPTZ,
        ended_by         TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS photo_work_one_active_idx
        ON photo_work (assignee_id) WHERE status = 'active';
    `,
  },
  {
    // STG-1 (04-Dec-2026) — the rows of a whole-container upload while its
    // request waits for the second admin. They are too many for the
    // ApprovalQueue cell, and the file they waited in sits on the bot's own
    // disk, which every deploy replaces. Keyed by the payload's SHA-256,
    // the fingerprint the request already carries. A working copy: deleted
    // when the container lands, swept after 30 days, never backed up.
    // Numbered 008: 006 stays reserved for WA-1 and 007 is Photo Work.
    id: '008_staged_uploads',
    sql: `
      CREATE TABLE IF NOT EXISTS staged_uploads (
        sha256      TEXT PRIMARY KEY,
        row_count   INTEGER NOT NULL DEFAULT 0,
        payload     TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS staged_uploads_created_idx ON staged_uploads (created_at);
    `,
  },
];

/**
 * Apply every unapplied migration, in order. Safe to run on every boot.
 * @returns {Promise<{applied: string[], skipped: number}|null>} null when PG is off.
 */
async function migrate() {
  if (!pool.isEnabled()) return null;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  const done = new Set(
    ((await pool.query('SELECT id FROM schema_migrations')) || { rows: [] })
      .rows.map((r) => r.id),
  );
  const applied = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    await pool.withTransaction(async (client) => {
      await client.query(m.sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
    });
    applied.push(m.id);
    logger.info(`migrations: applied ${m.id}`);
  }
  return { applied, skipped: MIGRATIONS.length - applied.length };
}

module.exports = { migrate, _internals: { MIGRATIONS } };
