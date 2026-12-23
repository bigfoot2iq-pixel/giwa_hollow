-- Migration: 20261223_marketplace_points_ingest.sql
-- Points at high volume: running totals plus an ingest endpoint for the
-- marketplace indexer (lib/market-indexer).
--
--   * marketplace_point_totals / marketplace_point_wallets keep each wallet's
--     running total, so balances and the leaderboard no longer add up the
--     whole ledger on every request. Triggers keep them in step with every
--     writer of marketplace_point_events.
--   * marketplace_points_ingest(events) applies rules and intervals to a batch
--     of raw events, with the semantics of lib/marketplace/points.ts.
--   * marketplace_points_snapshot() feeds the public points.json.
--   * marketplace_points_prune() drops old ledger rows and keeps the totals.
--
-- Run in the Supabase SQL editor after 20261221_marketplace_points_leaderboard.sql.
-- Works with the app version deployed before it. Re-running is safe: totals
-- are only backfilled while empty, because a pruned ledger can no longer
-- reproduce them. For the same reason do not re-run 20261220 or 20261221 on
-- their own afterwards (they restore ledger-based reads); re-run this file too.

BEGIN;

-- Block ledger writers until the triggers and the backfill are both in place.
-- Taken first, and at full strength, so nothing below has to upgrade the lock.
LOCK TABLE marketplace_point_events IN ACCESS EXCLUSIVE MODE;

-- The app writes lower-case wallets; normalise any row that was added by hand,
-- so the lookups below can use the wallet indexes.
UPDATE marketplace_point_events SET wallet = lower(wallet) WHERE wallet <> lower(wallet);

-- ─── Running totals ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS marketplace_point_totals (
  wallet TEXT NOT NULL,
  scope VARCHAR(16) NOT NULL CHECK (scope IN ('ariwa', 'other')),
  points BIGINT NOT NULL,
  events BIGINT NOT NULL,
  first_awarded_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (wallet, scope)
);

-- Both scopes combined: what the leaderboard ranks by.
CREATE TABLE IF NOT EXISTS marketplace_point_wallets (
  wallet TEXT PRIMARY KEY,
  points BIGINT NOT NULL,
  events BIGINT NOT NULL,
  first_awarded_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS marketplace_point_wallets_rank_idx
  ON marketplace_point_wallets (points DESC, first_awarded_at ASC, wallet ASC);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM marketplace_point_totals) THEN
    INSERT INTO marketplace_point_totals (wallet, scope, points, events, first_awarded_at)
    SELECT lower(wallet), scope, SUM(points), COUNT(*), MIN(created_at)
    FROM marketplace_point_events
    GROUP BY lower(wallet), scope;

    DELETE FROM marketplace_point_wallets;
    INSERT INTO marketplace_point_wallets (wallet, points, events, first_awarded_at)
    SELECT wallet, SUM(points), SUM(events), MIN(first_awarded_at)
    FROM marketplace_point_totals
    GROUP BY wallet;
  END IF;
END $$;

-- Statement-level: a 500-row insert updates each wallet once. Rows are touched
-- in wallet order so concurrent writers cannot deadlock.
CREATE OR REPLACE FUNCTION marketplace_point_totals_sync()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d RECORD;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    DELETE FROM marketplace_point_totals;
    DELETE FROM marketplace_point_wallets;
    RETURN NULL;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO marketplace_point_totals AS t (wallet, scope, points, events, first_awarded_at)
    SELECT lower(wallet), scope, SUM(points), COUNT(*), MIN(created_at)
    FROM new_rows
    GROUP BY lower(wallet), scope
    ORDER BY 1, 2
    ON CONFLICT (wallet, scope) DO UPDATE SET
      points = t.points + EXCLUDED.points,
      events = t.events + EXCLUDED.events,
      first_awarded_at = LEAST(t.first_awarded_at, EXCLUDED.first_awarded_at);

    INSERT INTO marketplace_point_wallets AS t (wallet, points, events, first_awarded_at)
    SELECT lower(wallet), SUM(points), COUNT(*), MIN(created_at)
    FROM new_rows
    GROUP BY lower(wallet)
    ORDER BY 1
    ON CONFLICT (wallet) DO UPDATE SET
      points = t.points + EXCLUDED.points,
      events = t.events + EXCLUDED.events,
      first_awarded_at = LEAST(t.first_awarded_at, EXCLUDED.first_awarded_at);
  END IF;

  -- Pruning drops history, not points.
  IF TG_OP = 'UPDATE'
     OR (TG_OP = 'DELETE'
         AND COALESCE(current_setting('marketplace_points.pruning', TRUE), '') <> 'on') THEN
    FOR d IN
      SELECT lower(wallet) AS wallet, scope, SUM(points) AS points, COUNT(*) AS events,
             MIN(created_at) AS first_at
      FROM old_rows
      GROUP BY lower(wallet), scope
      ORDER BY 1, 2
    LOOP
      UPDATE marketplace_point_totals t SET
        points = t.points - d.points,
        events = t.events - d.events,
        -- Only the loss of the first award itself can move the tie-break.
        first_awarded_at = CASE WHEN d.first_at <= t.first_awarded_at THEN COALESCE(
          (SELECT MIN(e.created_at) FROM marketplace_point_events e
           WHERE e.wallet = d.wallet AND e.scope = d.scope),
          t.first_awarded_at) ELSE t.first_awarded_at END
      WHERE t.wallet = d.wallet AND t.scope = d.scope;

      UPDATE marketplace_point_wallets t SET
        points = t.points - d.points,
        events = t.events - d.events,
        first_awarded_at = CASE WHEN d.first_at <= t.first_awarded_at THEN COALESCE(
          (SELECT MIN(e.created_at) FROM marketplace_point_events e WHERE e.wallet = d.wallet),
          t.first_awarded_at) ELSE t.first_awarded_at END
      WHERE t.wallet = d.wallet;

      DELETE FROM marketplace_point_totals
      WHERE wallet = d.wallet AND scope = d.scope AND events <= 0;
      DELETE FROM marketplace_point_wallets WHERE wallet = d.wallet AND events <= 0;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS marketplace_point_totals_insert ON marketplace_point_events;
CREATE TRIGGER marketplace_point_totals_insert
  AFTER INSERT ON marketplace_point_events
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION marketplace_point_totals_sync();

DROP TRIGGER IF EXISTS marketplace_point_totals_update ON marketplace_point_events;
CREATE TRIGGER marketplace_point_totals_update
  AFTER UPDATE ON marketplace_point_events
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION marketplace_point_totals_sync();

DROP TRIGGER IF EXISTS marketplace_point_totals_delete ON marketplace_point_events;
CREATE TRIGGER marketplace_point_totals_delete
  AFTER DELETE ON marketplace_point_events
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION marketplace_point_totals_sync();

DROP TRIGGER IF EXISTS marketplace_point_totals_truncate ON marketplace_point_events;
CREATE TRIGGER marketplace_point_totals_truncate
  AFTER TRUNCATE ON marketplace_point_events
  FOR EACH STATEMENT EXECUTE FUNCTION marketplace_point_totals_sync();

-- ─── Reads, same shape as before ──────────────────────────────────────
CREATE OR REPLACE VIEW marketplace_point_balances AS
SELECT wallet, scope, points, events
FROM marketplace_point_totals;

ALTER VIEW marketplace_point_balances SET (security_invoker = TRUE);

CREATE OR REPLACE FUNCTION marketplace_points_leaderboard(
  limit_count INTEGER DEFAULT 10,
  offset_count INTEGER DEFAULT 0
)
RETURNS TABLE (
  rank BIGINT,
  wallet TEXT,
  points BIGINT,
  total_count BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    GREATEST(COALESCE(offset_count, 0), 0)
      + ROW_NUMBER() OVER (ORDER BY p.points DESC, p.first_awarded_at ASC, p.wallet ASC),
    p.wallet,
    p.points,
    (SELECT COUNT(*) FROM marketplace_point_wallets)
  FROM (
    SELECT w.wallet, w.points, w.first_awarded_at
    FROM marketplace_point_wallets w
    ORDER BY w.points DESC, w.first_awarded_at ASC, w.wallet ASC
    LIMIT GREATEST(COALESCE(limit_count, 10), 1)
    OFFSET GREATEST(COALESCE(offset_count, 0), 0)
  ) p
  ORDER BY 1;
$$;

-- ─── Ingest ───────────────────────────────────────────────────────────
-- `events` is an array of PointsIngestEvent (lib/marketplace/snapshot.ts).
-- Same rules as resolvePointAward + canAwardWithinInterval. Malformed elements
-- are skipped: one bad row must not block the indexer's queue forever.
CREATE OR REPLACE FUNCTION marketplace_points_ingest(events JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  e RECORD;
  r RECORD;
  now_s BIGINT;
  last_at TIMESTAMPTZ;
  inserted INTEGER;
  awarded INTEGER := 0;
BEGIN
  IF events IS NULL OR jsonb_typeof(events) <> 'array' THEN
    RAISE EXCEPTION 'events must be a JSON array' USING ERRCODE = '22023';
  END IF;

  -- One batch at a time: the interval check reads awards the previous batch wrote.
  PERFORM pg_advisory_xact_lock(hashtext('marketplace_points_ingest'));
  now_s := floor(extract(epoch FROM clock_timestamp()));

  FOR e IN
    SELECT
      x->>'event_key' AS event_key,
      x->>'scope' AS scope,
      x->>'activity' AS activity,
      lower(x->>'wallet') AS wallet,
      lower(x->>'collection') AS collection,
      x->>'token_id' AS token_id,
      x->>'tx_hash' AS tx_hash,
      CASE WHEN x->>'block_number' ~ '^[0-9]{1,18}$' THEN (x->>'block_number')::BIGINT END AS block_number,
      CASE WHEN x->>'timestamp' ~ '^[0-9]{1,11}$' THEN (x->>'timestamp')::BIGINT END AS at_s
    FROM jsonb_array_elements(events) AS x
    ORDER BY at_s ASC NULLS LAST, (x->>'event_key') COLLATE "C"
  LOOP
    CONTINUE WHEN e.at_s IS NULL OR e.at_s <= 0
      OR COALESCE(e.event_key, '') = ''
      OR e.wallet IS NULL OR e.wallet !~ '^0x[0-9a-f]{40}$' OR e.wallet ~ '^0x0{40}$'
      OR e.collection IS NULL OR e.collection !~ '^0x[0-9a-f]{40}$'
      OR e.tx_hash IS NULL OR e.tx_hash !~ '^0x[0-9a-fA-F]{64}$';

    SELECT ru.id, ru.points, s.window_hours::BIGINT * 3600 AS seconds INTO r
    FROM marketplace_point_scopes s
    JOIN marketplace_point_rules ru ON ru.scope = s.scope
    WHERE s.scope = e.scope AND s.enabled
      AND ru.activity = e.activity AND ru.enabled AND ru.points > 0;
    CONTINUE WHEN NOT FOUND;
    CONTINUE WHEN e.at_s < now_s - r.seconds OR e.at_s > now_s + 300;

    SELECT pe.event_timestamp INTO last_at
    FROM marketplace_point_events pe
    WHERE pe.wallet = e.wallet AND pe.scope = e.scope AND pe.activity = e.activity
    ORDER BY pe.event_timestamp DESC
    LIMIT 1;
    CONTINUE WHEN last_at IS NOT NULL
      AND e.at_s - floor(extract(epoch FROM last_at)) < r.seconds;

    INSERT INTO marketplace_point_events
      (event_key, wallet, scope, activity, collection, token_id, points, rule_id,
       tx_hash, block_number, event_timestamp)
    VALUES
      (e.event_key, e.wallet, e.scope, e.activity, e.collection, e.token_id, r.points, r.id,
       e.tx_hash, e.block_number, to_timestamp(e.at_s))
    ON CONFLICT (event_key) DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    awarded := awarded + inserted;
  END LOOP;

  INSERT INTO marketplace_point_sync (id, last_synced_at, last_error, updated_at)
  VALUES (1, clock_timestamp(), NULL, clock_timestamp())
  ON CONFLICT (id) DO UPDATE SET
    last_synced_at = EXCLUDED.last_synced_at,
    last_error = NULL,
    updated_at = EXCLUDED.updated_at;

  RETURN awarded;
END;
$$;

-- ─── Public snapshot ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION marketplace_points_snapshot()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
SET timezone = 'UTC'
AS $$
  SELECT jsonb_build_object(
    'scopes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'scope', s.scope, 'enabled', s.enabled,
        'windowHours', s.window_hours, 'updatedAt', s.updated_at) ORDER BY s.scope)
      FROM marketplace_point_scopes s), '[]'::JSONB),
    'rules', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.id, 'scope', r.scope, 'activity', r.activity, 'points', r.points,
        'enabled', r.enabled, 'createdAt', r.created_at, 'updatedAt', r.updated_at)
        ORDER BY r.created_at, r.scope, r.activity)
      FROM marketplace_point_rules r), '[]'::JSONB),
    'leaderboard', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'rank', l.rank, 'wallet', l.wallet, 'points', l.points) ORDER BY l.rank)
      FROM marketplace_points_leaderboard(100, 0) l), '[]'::JSONB),
    'total', (SELECT COUNT(*) FROM marketplace_point_wallets)
  );
$$;

-- ─── Retention ────────────────────────────────────────────────────────
-- Deletes ledger rows older than retention_days, never less than 30 days or
-- the longest award interval plus a day (the interval check needs them).
-- Totals are kept. If an interval is later raised past what was kept, a wallet
-- whose last award was pruned can earn that activity again early.
CREATE OR REPLACE FUNCTION marketplace_points_prune(retention_days INTEGER DEFAULT 30)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  keep_hours INTEGER;
  deleted BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('marketplace_points_ingest'));
  SELECT GREATEST(COALESCE(retention_days, 30) * 24, 30 * 24, COALESCE(MAX(window_hours), 0) + 24)
  INTO keep_hours
  FROM marketplace_point_scopes;

  PERFORM set_config('marketplace_points.pruning', 'on', TRUE);
  DELETE FROM marketplace_point_events
  WHERE event_timestamp < NOW() - make_interval(hours => keep_hours);
  GET DIAGNOSTICS deleted = ROW_COUNT;
  PERFORM set_config('marketplace_points.pruning', 'off', TRUE);
  RETURN deleted;
END;
$$;

-- Optional, once the ledger grows large (needs pg_cron):
-- SELECT cron.schedule('marketplace-points-prune', '17 3 * * *', 'SELECT marketplace_points_prune(30)');

-- ─── Access: server routes (service role) only ────────────────────────
ALTER TABLE marketplace_point_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_point_wallets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE marketplace_point_totals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE marketplace_point_wallets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE marketplace_point_balances FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE marketplace_point_totals TO service_role;
GRANT ALL ON TABLE marketplace_point_wallets TO service_role;
GRANT SELECT ON TABLE marketplace_point_balances TO service_role;

REVOKE ALL ON FUNCTION marketplace_point_totals_sync() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION marketplace_points_leaderboard(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION marketplace_points_ingest(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION marketplace_points_snapshot() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION marketplace_points_prune(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION marketplace_points_leaderboard(INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION marketplace_points_ingest(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION marketplace_points_snapshot() TO service_role;
GRANT EXECUTE ON FUNCTION marketplace_points_prune(INTEGER) TO service_role;

COMMIT;

-- Let PostgREST see the new functions right away.
NOTIFY pgrst, 'reload schema';
