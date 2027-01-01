-- TAG-1 · Tag a customer's shop on the map — the database MODEL of the proposal (version 5).
--
-- NOT a migration and NOT run by the bot. It is the schema and the statements an independent
-- reviewer wrote from the proposal and RAN on a local PostgreSQL 16.15 on 31-Dec-2026, with the
-- races between two sessions, the time limits and the real dump and restore
-- (specs/TAG-1_SHOP_TAG.md, sections 7, 11 and 15). Kept so that a build starts from what was run.
--
-- What the build still has to add to it (decided after this model was run):
--   * the status 'open' (the tile was opened, no position yet; tg_message_id is then empty),
--     one open row a person, swept after a day;
--   * rev (counted up at every change; the approval names it instead of the customer id);
--   * admins_told_at, tagger_told_at (a card or a notice that is owed is sent by the tick);
--   * Telegram ids as BIGINT (here: text that must be digits);
--   * a position that arrives while a saved tag is open REPLACES that tag's position
--     (lat, lng, accuracy_m, tg_message_id of a SAVED row may change; the guard below refuses it);
--   * a merged customer's tags take the surviving id, also on an approved row
--     (the guard below refuses it: "the decision of tag … is not rewritten");
--   * no position ever in shop_tag_events.detail (held below), a log line, a usage event or a sheet.
--
-- ============================================================================================
-- PART 1 · the tables, the guard, the view
-- ============================================================================================
CREATE TABLE IF NOT EXISTS shop_tags (
  id               BIGSERIAL PRIMARY KEY,
  status           TEXT NOT NULL DEFAULT 'saved'
                   CHECK (status IN ('saved','waiting','approved','rejected','removed')),
  lat              DOUBLE PRECISION,
  lng              DOUBLE PRECISION,
  accuracy_m       REAL,
  tg_message_id    BIGINT NOT NULL,
  tagged_by        TEXT NOT NULL CHECK (tagged_by ~ '^[0-9]+$'),            -- + an id is digits, never ' 777'
  tagged_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  customer_id      TEXT,
  customer_name    TEXT,
  shop_name        TEXT,
  place_name       TEXT,
  hint             JSONB NOT NULL DEFAULT '[]'::jsonb,
  category_options JSONB NOT NULL DEFAULT '[]'::jsonb,
  categories       JSONB NOT NULL DEFAULT '[]'::jsonb,
  sent_at          TIMESTAMPTZ,
  named_by         TEXT,
  named_at         TIMESTAMPTZ,
  decided_by       TEXT CHECK (decided_by IS NULL OR decided_by ~ '^[0-9]+$'), -- +
  decided_at       TIMESTAMPTZ,
  reject_reason    TEXT,
  own_admin        BOOLEAN NOT NULL DEFAULT false,
  admin_cards      JSONB NOT NULL DEFAULT '[]'::jsonb,
  removed_by       TEXT,
  removed_at       TIMESTAMPTZ,
  remove_reason    TEXT,
  -- + a tag that is not rejected HAS a position, and it is a place on earth
  CONSTRAINT shop_tags_position_ck CHECK (
    status = 'rejected' OR (lat IS NOT NULL AND lng IS NOT NULL
      AND lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)),
  -- + nothing waits without a customer or a typed shop name
  CONSTRAINT shop_tags_waiting_ck CHECK (
    status <> 'waiting' OR ((customer_id IS NOT NULL AND customer_id <> '') OR COALESCE(shop_name, '') <> '')),
  -- + a sent tag has its sent time; an admin's own save never waited
  CONSTRAINT shop_tags_sent_ck CHECK (
    (status = 'saved' AND sent_at IS NULL) OR (status <> 'saved' AND (sent_at IS NOT NULL OR own_admin))),
  -- the proposal's (b), also true of a REMOVED place (it was approved), with a time and no empty name
  CONSTRAINT shop_tags_approved_ck CHECK (
    status NOT IN ('approved','removed') OR (
      customer_id IS NOT NULL AND customer_id <> ''
      AND (CASE WHEN jsonb_typeof(categories) = 'array' THEN jsonb_array_length(categories) >= 1 ELSE false END)
      AND NOT categories @> '[""]'::jsonb                                    -- +
      AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),               -- + decided_at
  -- the proposal's (c), both ways round: own_admin <=> approver is the tagger
  CONSTRAINT shop_tags_four_eyes_ck CHECK (
    status NOT IN ('approved','removed') OR (own_admin = (decided_by = tagged_by))),
  -- + own_admin only ever on a decided place
  CONSTRAINT shop_tags_own_ck CHECK (NOT own_admin OR status IN ('approved','removed')),
  -- the proposal's (d)
  CONSTRAINT shop_tags_rejected_ck CHECK (
    status <> 'rejected' OR (
      lat IS NULL AND lng IS NULL AND accuracy_m IS NULL
      AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND reject_reason IS NOT NULL AND reject_reason <> ''
      AND decided_by <> tagged_by)),                                         -- +
  -- + a removed place says who and when
  CONSTRAINT shop_tags_removed_ck CHECK (
    (status = 'removed') = (removed_by IS NOT NULL AND removed_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_tags_one_per_message ON shop_tags (tagged_by, tg_message_id);
CREATE INDEX IF NOT EXISTS shop_tags_status_idx ON shop_tags (status, tagged_by);
CREATE INDEX IF NOT EXISTS shop_tags_customer_idx ON shop_tags (customer_id) WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS shop_tag_events (
  id      BIGSERIAL PRIMARY KEY,
  tag_id  BIGINT NOT NULL,
  at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  event   TEXT NOT NULL CHECK (event IN ('saved','sent','named','approved','rejected','removed','deleted')),
  actor   TEXT NOT NULL DEFAULT '',
  detail  JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (NOT (detail ?| ARRAY['lat','lng','latitude','longitude','location']))   -- + a trail row never carries a position
);
CREATE INDEX IF NOT EXISTS shop_tag_events_tag_idx ON shop_tag_events (tag_id, at);

-- + "A status moves by one statement that names the status it leaves" held BY THE DATABASE:
--   an UPDATE-only trigger (a restore INSERTs rows in their final state and must pass).
CREATE OR REPLACE FUNCTION shop_tags_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'saved' THEN
      RAISE EXCEPTION 'shop_tags: only a saved tag is deleted (tag % is %)', OLD.id, OLD.status
        USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_delete_guard';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'saved'    AND NEW.status IN ('waiting','approved'))
    OR (OLD.status = 'waiting'  AND NEW.status IN ('approved','rejected'))
    OR (OLD.status = 'approved' AND NEW.status = 'removed')) THEN
    RAISE EXCEPTION 'shop_tags: tag % cannot go from % to %', OLD.id, OLD.status, NEW.status
      USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_transition_guard';
  END IF;
  -- who tagged, which message and when never change
  IF (NEW.tagged_by, NEW.tg_message_id, NEW.tagged_at) IS DISTINCT FROM (OLD.tagged_by, OLD.tg_message_id, OLD.tagged_at) THEN
    RAISE EXCEPTION 'shop_tags: the tagger, message and time of tag % never change', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_origin_guard';
  END IF;
  -- the answers are frozen once the tag is sent, except the customer of a WAITING tag (S8)
  IF OLD.status <> 'saved' AND (
       (NEW.lat, NEW.lng, NEW.accuracy_m) IS DISTINCT FROM (OLD.lat, OLD.lng, OLD.accuracy_m) AND NEW.status <> 'rejected'
    OR (NEW.hint, NEW.category_options, NEW.shop_name, NEW.place_name) IS DISTINCT FROM (OLD.hint, OLD.category_options, OLD.shop_name, OLD.place_name)) THEN
    RAISE EXCEPTION 'shop_tags: the answers of tag % are frozen once it is sent', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_frozen_guard';
  END IF;
  -- a decided tag keeps its customer, its categories and its decision
  IF OLD.status IN ('approved','rejected','removed') AND
     (NEW.customer_id, NEW.categories, NEW.decided_by, NEW.decided_at, NEW.own_admin)
       IS DISTINCT FROM (OLD.customer_id, OLD.categories, OLD.decided_by, OLD.decided_at, OLD.own_admin) THEN
    RAISE EXCEPTION 'shop_tags: the decision of tag % is not rewritten', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'shop_tags_decided_guard';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS shop_tags_guard_trg ON shop_tags;
CREATE TRIGGER shop_tags_guard_trg BEFORE UPDATE OR DELETE ON shop_tags
  FOR EACH ROW EXECUTE FUNCTION shop_tags_guard();

-- + the trail is append-only
CREATE OR REPLACE FUNCTION shop_tag_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'shop_tag_events is append-only' USING ERRCODE = '23514', CONSTRAINT = 'shop_tag_events_append_only';
END $$;
DROP TRIGGER IF EXISTS shop_tag_events_guard_trg ON shop_tag_events;
CREATE TRIGGER shop_tag_events_guard_trg BEFORE UPDATE OR DELETE ON shop_tag_events
  FOR EACH ROW EXECUTE FUNCTION shop_tag_events_guard();

-- + "Nothing is a place before approval": the ONE thing a reader of places reads.
--   A view is not a table: the offsite backup (relkind 'r') and the restore pass it by.
CREATE OR REPLACE VIEW shop_places AS
  SELECT id, customer_id, customer_name, place_name, categories, lat, lng, accuracy_m,
         tagged_by, tagged_at, decided_by, decided_at, own_admin
    FROM shop_tags
   WHERE status = 'approved';

-- ============================================================================================
-- PART 2 · the statements, one per move
-- ============================================================================================
-- $n are bind parameters; every statement is ONE statement (a data-modifying
-- CTE writes the trail row in the same statement, so a move and its trail
-- are saved together or not at all, with a plain pool.query and no open
-- transaction left on a pooled connection).
-- "0 rows" is never an error: the caller then reads the row and says what is true.

-- S1  the saved tag at the position (screen 1 → 2).  $1 lat $2 lng $3 accuracy $4 message id $5 tagger $6 message time
WITH ins AS (
  INSERT INTO shop_tags (status, lat, lng, accuracy_m, tg_message_id, tagged_by, tagged_at)
  VALUES ('saved', $1, $2, $3, $4, $5, $6)
  ON CONFLICT (tagged_by, tg_message_id) DO NOTHING
  RETURNING id, tagged_by)
INSERT INTO shop_tag_events (tag_id, event, actor)
SELECT id, 'saved', tagged_by FROM ins
RETURNING tag_id;
-- 0 rows = Telegram delivered this message before:
--   SELECT id, status FROM shop_tags WHERE tagged_by = $5 AND tg_message_id = $4;

-- S2  setting the customer on a saved tag (tap 2).  $1 tag $2 tagger $3 customer id $4 customer name
UPDATE shop_tags
   SET customer_id = $3, customer_name = $4, shop_name = NULL
 WHERE id = $1 AND tagged_by = $2 AND status = 'saved'
RETURNING id;

-- S2b the ticks / the place name / the typed shop name: the SAME guard (tagger + status = 'saved').
UPDATE shop_tags SET hint = $3::jsonb, category_options = $4::jsonb
 WHERE id = $1 AND tagged_by = $2 AND status = 'saved' RETURNING id;

-- S3  Send (tap 3).  $1 tag $2 tagger
WITH mv AS (
  UPDATE shop_tags SET status = 'waiting', sent_at = now()
   WHERE id = $1 AND tagged_by = $2 AND status = 'saved'
     AND (customer_id IS NOT NULL OR COALESCE(shop_name, '') <> '')
  RETURNING id, tagged_by)
INSERT INTO shop_tag_events (tag_id, event, actor)
SELECT id, 'sent', tagged_by FROM mv
RETURNING tag_id;

-- S4  Send all.  $1 tagger
WITH mv AS (
  UPDATE shop_tags SET status = 'waiting', sent_at = now()
   WHERE tagged_by = $1 AND status = 'saved'
     AND (customer_id IS NOT NULL OR COALESCE(shop_name, '') <> '')
  RETURNING id, tagged_by)
INSERT INTO shop_tag_events (tag_id, event, actor)
SELECT id, 'sent', tagged_by FROM mv
RETURNING tag_id;

-- S5  an admin's approval.  $1 tag $2 approver $3 the customer id THE CARD SHOWED $4 the categories THE BUTTON SHOWED (json array of names)
WITH mv AS (
  UPDATE shop_tags
     SET status = 'approved', categories = $4::jsonb, decided_by = $2, decided_at = now()
   WHERE id = $1
     AND status = 'waiting'          -- names the status it leaves
     AND customer_id = $3            -- names the customer the card showed
     AND tagged_by <> $2             -- the approver is not the tagger
  RETURNING id)
INSERT INTO shop_tag_events (tag_id, event, actor, detail)
SELECT id, 'approved', $2, jsonb_build_object('categories', $4::jsonb, 'customer_id', $3::text) FROM mv
RETURNING tag_id;
-- NOT in the statement and NOT in any constraint: that $2 is an id of Railway ADMIN_IDS,
-- and that customer $3 is a live row of the Customers TAB. Both are code, before the statement.

-- S6  an admin's own save (the tag never waits).  $1 tag $2 the admin $3 categories
WITH mv AS (
  UPDATE shop_tags
     SET status = 'approved', own_admin = true, categories = $3::jsonb,
         decided_by = tagged_by, decided_at = now()
   WHERE id = $1 AND tagged_by = $2 AND status = 'saved' AND customer_id IS NOT NULL
  RETURNING id, tagged_by)
INSERT INTO shop_tag_events (tag_id, event, actor, detail)
SELECT id, 'approved', tagged_by, jsonb_build_object('own_admin', true) FROM mv
RETURNING tag_id;

-- S7  reject (the position is cleared in the same statement).  $1 tag $2 admin $3 reason
WITH mv AS (
  UPDATE shop_tags
     SET status = 'rejected', decided_by = $2, decided_at = now(), reject_reason = $3,
         lat = NULL, lng = NULL, accuracy_m = NULL
   WHERE id = $1 AND status = 'waiting' AND tagged_by <> $2
  RETURNING id)
INSERT INTO shop_tag_events (tag_id, event, actor, detail)
SELECT id, 'rejected', $2, jsonb_build_object('reason', $3::text) FROM mv
RETURNING tag_id;

-- S8  name the customer on a WAITING tag.  $1 tag $2 who names $3 new customer id $4 its name $5 the customer the namer's screen showed (NULL = none)
WITH mv AS (
  UPDATE shop_tags
     SET customer_id = $3, customer_name = $4, named_by = $2, named_at = now()
   WHERE id = $1 AND status = 'waiting'
     AND customer_id IS NOT DISTINCT FROM $5     -- names the customer it replaces
  RETURNING id)
INSERT INTO shop_tag_events (tag_id, event, actor, detail)
SELECT id, 'named', $2, jsonb_build_object('customer_id', $3::text, 'was', $5::text) FROM mv
RETURNING tag_id;

-- S9  remove a place.  $1 tag $2 admin $3 reason
WITH mv AS (
  UPDATE shop_tags SET status = 'removed', removed_by = $2, removed_at = now(), remove_reason = $3
   WHERE id = $1 AND status = 'approved'
  RETURNING id)
INSERT INTO shop_tag_events (tag_id, event, actor, detail)
SELECT id, 'removed', $2, jsonb_build_object('reason', $3::text) FROM mv
RETURNING tag_id;

-- S10 the 14-day sweep of saved tags.  $1 days
DELETE FROM shop_tags
 WHERE status = 'saved' AND tagged_at < now() - ($1::int * interval '1 day')
RETURNING id;
