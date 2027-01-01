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
  {
    // TAG-1 (31-Dec-2026) — 🏪 Tag a Shop: a customer's shop at a position on
    // the map (`shop_tags`), its trail (`shop_tag_events`, never a position)
    // and the view of approved places (`shop_places`). A working record with
    // rules of its own — Postgres, never a sheet (rule 5b); the only file
    // that names these is src/repositories/shopTagsRepository.js.
    // Numbered 009: 006 stays reserved for WA-1, 007 is Photo Work, 008 the
    // staged uploads. The FIRST trigger, function and view of the code base:
    // the status line and the frozen answers are held by the database itself
    // (`shop_tags_guard`), the trail is append-only (`shop_tag_events_guard`).
    // One BIGSERIAL key per table, no foreign key, no INSERT trigger: the
    // offsite backup and its restore read and write both tables as they are.
    // The SQL below is kept left-aligned and byte for byte as it was reviewed;
    // every statement is idempotent. Never edit it once it has run anywhere.
    id: '009_shop_tags',
    sql: `-- TAG-1 · migration 009_shop_tags (the FINAL schema the build uses; derived from
-- specs/TAG-1_SQL_MODEL.sql plus the additions its head lists).
--
-- Rules the offsite backup and its restore need (run on a real PostgreSQL 16 in the review):
-- one BIGSERIAL key per table, no foreign key, no generated column, no INSERT trigger.
-- Every statement is idempotent (IF NOT EXISTS / OR REPLACE / DROP … IF EXISTS).

CREATE TABLE IF NOT EXISTS shop_tags (
  id                BIGSERIAL PRIMARY KEY,
  status            TEXT NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open','saved','waiting','approved','rejected','removed')),
  rev               INTEGER NOT NULL DEFAULT 0,
  lat               DOUBLE PRECISION,
  lng               DOUBLE PRECISION,
  accuracy_m        REAL,
  tg_message_id     BIGINT,
  tagged_by         BIGINT NOT NULL CHECK (tagged_by > 0),
  tagged_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  await_position_at TIMESTAMPTZ,
  customer_id       TEXT,
  customer_name     TEXT,
  shop_name         TEXT,
  shop_kind         TEXT CHECK (shop_kind IS NULL OR shop_kind IN ('new','later')),
  place_name        TEXT,
  hint              JSONB NOT NULL DEFAULT '[]'::jsonb,
  category_options  JSONB NOT NULL DEFAULT '[]'::jsonb,
  categories        JSONB NOT NULL DEFAULT '[]'::jsonb,
  sent_at           TIMESTAMPTZ,
  named_by          BIGINT,
  named_at          TIMESTAMPTZ,
  decided_by        BIGINT,
  decided_at        TIMESTAMPTZ,
  reject_reason     TEXT,
  own_admin         BOOLEAN NOT NULL DEFAULT false,
  ui                JSONB NOT NULL DEFAULT '{}'::jsonb,
  admin_cards       JSONB NOT NULL DEFAULT '[]'::jsonb,
  admins_told_at    TIMESTAMPTZ,
  tagger_told_at    TIMESTAMPTZ,
  reminded_at       TIMESTAMPTZ,
  removed_by        BIGINT,
  removed_at        TIMESTAMPTZ,
  remove_reason     TEXT,
  -- an OPEN row is only the wait for a position: it has none
  CONSTRAINT shop_tags_open_ck CHECK (
    status <> 'open' OR (lat IS NULL AND lng IS NULL AND accuracy_m IS NULL AND tg_message_id IS NULL)),
  -- every other tag that is not rejected HAS a position, and it is a place on earth
  CONSTRAINT shop_tags_position_ck CHECK (
    status IN ('open','rejected') OR (tg_message_id IS NOT NULL AND lat IS NOT NULL AND lng IS NOT NULL
      AND lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)),
  -- nothing waits without a customer or a typed shop name
  CONSTRAINT shop_tags_waiting_ck CHECK (
    status <> 'waiting' OR (customer_id IS NOT NULL AND customer_id <> '') OR COALESCE(shop_name, '') <> ''),
  -- a sent tag has its sent time; an admin's own save never waited
  CONSTRAINT shop_tags_sent_ck CHECK (
    (status IN ('open','saved') AND sent_at IS NULL)
    OR (status NOT IN ('open','saved') AND (sent_at IS NOT NULL OR own_admin))),
  -- a place (also a removed one) has a customer, at least one category, an approver and a time
  CONSTRAINT shop_tags_approved_ck CHECK (
    status NOT IN ('approved','removed') OR (
      customer_id IS NOT NULL AND customer_id <> ''
      AND (CASE WHEN jsonb_typeof(categories) = 'array' THEN jsonb_array_length(categories) >= 1 ELSE false END)
      AND NOT categories @> '[""]'::jsonb
      AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  -- four eyes, both ways round: own_admin <=> the approver is the tagger
  CONSTRAINT shop_tags_four_eyes_ck CHECK (
    status NOT IN ('approved','removed') OR (own_admin = (decided_by = tagged_by))),
  CONSTRAINT shop_tags_own_ck CHECK (NOT own_admin OR status IN ('approved','removed')),
  -- a rejected tag has no position and keeps who, when and why; never rejected by its tagger
  CONSTRAINT shop_tags_rejected_ck CHECK (
    status <> 'rejected' OR (
      lat IS NULL AND lng IS NULL AND accuracy_m IS NULL
      AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND reject_reason IS NOT NULL AND reject_reason <> ''
      AND decided_by <> tagged_by)),
  -- a removed place says who and when
  CONSTRAINT shop_tags_removed_ck CHECK (
    (status = 'removed') = (removed_by IS NOT NULL AND removed_at IS NOT NULL))
);
-- one position message is one tag; one wait for a position a person
CREATE UNIQUE INDEX IF NOT EXISTS shop_tags_one_per_message ON shop_tags (tagged_by, tg_message_id);
CREATE UNIQUE INDEX IF NOT EXISTS shop_tags_one_open ON shop_tags (tagged_by) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS shop_tags_status_idx ON shop_tags (status, tagged_by);
CREATE INDEX IF NOT EXISTS shop_tags_customer_idx ON shop_tags (customer_id) WHERE status IN ('approved','waiting');

CREATE TABLE IF NOT EXISTS shop_tag_events (
  id      BIGSERIAL PRIMARY KEY,
  tag_id  BIGINT NOT NULL,
  at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  event   TEXT NOT NULL CHECK (event IN
            ('saved','position','sent','named','approved','rejected','removed','deleted','swept','merged')),
  actor   TEXT NOT NULL DEFAULT '',
  detail  JSONB NOT NULL DEFAULT '{}'::jsonb
          CHECK (NOT (detail ?| ARRAY['lat','lng','latitude','longitude','location','accuracy_m']))
);
CREATE INDEX IF NOT EXISTS shop_tag_events_tag_idx ON shop_tag_events (tag_id, at);

-- A status moves only along one line, by a statement that names the status it leaves.
-- UPDATE and DELETE only: a restore INSERTs rows in their final state and must pass.
CREATE OR REPLACE FUNCTION shop_tags_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status NOT IN ('open','saved') THEN
      RAISE EXCEPTION 'shop_tags: only an unsent tag is deleted' USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_delete_guard';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'open'     AND NEW.status = 'saved')
    OR (OLD.status = 'saved'    AND NEW.status IN ('waiting','approved'))
    OR (OLD.status = 'waiting'  AND NEW.status IN ('approved','rejected'))
    OR (OLD.status = 'approved' AND NEW.status = 'removed')) THEN
    RAISE EXCEPTION 'shop_tags: a tag cannot make that move' USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_transition_guard';
  END IF;
  -- who tagged never changes; the message and its time only while the tag is unsent
  IF NEW.tagged_by IS DISTINCT FROM OLD.tagged_by THEN
    RAISE EXCEPTION 'shop_tags: the tagger never changes' USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_origin_guard';
  END IF;
  IF OLD.status NOT IN ('open','saved') THEN
    IF (NEW.tg_message_id, NEW.tagged_at) IS DISTINCT FROM (OLD.tg_message_id, OLD.tagged_at) THEN
      RAISE EXCEPTION 'shop_tags: the message of a sent tag never changes' USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_origin_guard';
    END IF;
    -- the answers are frozen once the tag is sent (the customer is named by its own statement)
    IF ((NEW.lat, NEW.lng, NEW.accuracy_m) IS DISTINCT FROM (OLD.lat, OLD.lng, OLD.accuracy_m) AND NEW.status <> 'rejected')
       OR (NEW.hint, NEW.category_options, NEW.shop_name, NEW.shop_kind, NEW.place_name)
          IS DISTINCT FROM (OLD.hint, OLD.category_options, OLD.shop_name, OLD.shop_kind, OLD.place_name) THEN
      RAISE EXCEPTION 'shop_tags: the answers of a sent tag are frozen' USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_frozen_guard';
    END IF;
  END IF;
  -- a decided tag keeps its categories and its decision (its customer may follow a merge)
  IF OLD.status IN ('approved','rejected','removed') AND
     (NEW.categories, NEW.decided_by, NEW.decided_at, NEW.own_admin, NEW.reject_reason)
       IS DISTINCT FROM (OLD.categories, OLD.decided_by, OLD.decided_at, OLD.own_admin, OLD.reject_reason) THEN
    RAISE EXCEPTION 'shop_tags: a decision is not rewritten' USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_decided_guard';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS shop_tags_guard_trg ON shop_tags;
CREATE TRIGGER shop_tags_guard_trg BEFORE UPDATE OR DELETE ON shop_tags
  FOR EACH ROW EXECUTE FUNCTION shop_tags_guard();

-- the trail is append-only
CREATE OR REPLACE FUNCTION shop_tag_events_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'shop_tag_events is append-only' USING ERRCODE = '23514', CONSTRAINT = 'shop_tag_events_append_only';
END $fn$;
DROP TRIGGER IF EXISTS shop_tag_events_guard_trg ON shop_tag_events;
CREATE TRIGGER shop_tag_events_guard_trg BEFORE UPDATE OR DELETE ON shop_tag_events
  FOR EACH ROW EXECUTE FUNCTION shop_tag_events_guard();

-- "Nothing is a place before approval": the one thing a reader of places reads.
CREATE OR REPLACE VIEW shop_places AS
  SELECT id, customer_id, customer_name, place_name, categories, lat, lng, accuracy_m,
         tagged_by, tagged_at, decided_by, decided_at, own_admin
    FROM shop_tags
   WHERE status = 'approved';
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
