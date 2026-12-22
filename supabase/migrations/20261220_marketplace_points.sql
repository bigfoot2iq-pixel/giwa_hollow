-- Migration: 20261220_marketplace_points.sql
-- Marketplace wallet points.
--
-- Two independent pools (scopes):
--   * ariwa — ARIWA collection activity and ARIWA token swap trades
--   * other — activity on every other launched collection, combined
-- Each scope has its own rolling award interval in hours (`window_hours`) and
-- its own activity rules. A wallet can earn each activity rule once per
-- interval in its pool; activity older than the interval does not qualify.
-- Every qualifying on-chain event is recorded once in marketplace_point_events
-- under its log key (tx hash + log index), so one activity can never be
-- counted twice or in both pools.
--
-- Run in the Supabase SQL editor after deploying the API routes. Re-running is
-- safe and upgrades tables created by the earlier timestamp-window version.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ─── Scope intervals ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS marketplace_point_scopes (
  scope VARCHAR(16) PRIMARY KEY CHECK (scope IN ('ariwa', 'other')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  window_hours INTEGER NOT NULL DEFAULT 24
    CONSTRAINT marketplace_point_scopes_window_hours_check
    CHECK (window_hours BETWEEN 1 AND 8760),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade an earlier preview table that used explicit window_start/window_end.
ALTER TABLE marketplace_point_scopes
  ADD COLUMN IF NOT EXISTS window_hours INTEGER NOT NULL DEFAULT 24;
ALTER TABLE marketplace_point_scopes
  DROP CONSTRAINT IF EXISTS marketplace_point_scopes_window_order;
ALTER TABLE marketplace_point_scopes
  DROP COLUMN IF EXISTS window_start;
ALTER TABLE marketplace_point_scopes
  DROP COLUMN IF EXISTS window_end;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'marketplace_point_scopes_window_hours_check'
      AND conrelid = 'marketplace_point_scopes'::regclass
  ) THEN
    ALTER TABLE marketplace_point_scopes
      ADD CONSTRAINT marketplace_point_scopes_window_hours_check
      CHECK (window_hours BETWEEN 1 AND 8760);
  END IF;
END $$;

INSERT INTO marketplace_point_scopes (scope, enabled, window_hours)
VALUES
  ('ariwa', TRUE, 24),
  ('other', TRUE, 24)
ON CONFLICT (scope) DO NOTHING;

-- ─── Activity rules ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS marketplace_point_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scope VARCHAR(16) NOT NULL REFERENCES marketplace_point_scopes(scope) ON DELETE CASCADE,
  activity VARCHAR(32) NOT NULL
    CHECK (activity IN ('sale', 'sell', 'token_buy', 'token_sell', 'listing', 'offer', 'collection_offer', 'transfer', 'mint')),
  points INTEGER NOT NULL CHECK (points BETWEEN 1 AND 1000000),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT marketplace_point_rules_scope_activity_key UNIQUE (scope, activity)
);

-- Upgrade rules tables created before ARIWA token buy/sell rules existed.
ALTER TABLE marketplace_point_rules
  DROP CONSTRAINT IF EXISTS marketplace_point_rules_activity_check;
ALTER TABLE marketplace_point_rules
  ADD CONSTRAINT marketplace_point_rules_activity_check
  CHECK (activity IN ('sale', 'sell', 'token_buy', 'token_sell', 'listing', 'offer', 'collection_offer', 'transfer', 'mint'));

CREATE INDEX IF NOT EXISTS marketplace_point_rules_scope_idx
  ON marketplace_point_rules (scope, enabled);

-- Starter test rules: buy = 200 points, sell = 100 points in both pools.
-- ARIWA token buy/sell live in the ARIWA pool with the same starter amounts.
-- The admin can edit or replace these from /admin (Marketplace tab).
INSERT INTO marketplace_point_rules (scope, activity, points, enabled)
VALUES
  ('ariwa', 'sale', 200, TRUE),
  ('ariwa', 'sell', 100, TRUE),
  ('ariwa', 'token_buy', 200, TRUE),
  ('ariwa', 'token_sell', 100, TRUE),
  ('other', 'sale', 200, TRUE),
  ('other', 'sell', 100, TRUE)
ON CONFLICT (scope, activity) DO NOTHING;

-- ─── Awarded point events (append-only ledger) ────────────────────────
CREATE TABLE IF NOT EXISTS marketplace_point_events (
  id BIGSERIAL PRIMARY KEY,
  -- Chain log identity. UNIQUE makes the sync idempotent and prevents the
  -- same activity from being awarded twice.
  event_key TEXT NOT NULL UNIQUE,
  wallet VARCHAR(42) NOT NULL,
  scope VARCHAR(16) NOT NULL CHECK (scope IN ('ariwa', 'other')),
  activity VARCHAR(32) NOT NULL
    CHECK (activity IN ('sale', 'sell', 'token_buy', 'token_sell', 'listing', 'offer', 'collection_offer', 'transfer', 'mint')),
  collection VARCHAR(42) NOT NULL,
  token_id TEXT,
  points INTEGER NOT NULL CHECK (points > 0),
  rule_id UUID REFERENCES marketplace_point_rules(id) ON DELETE SET NULL,
  tx_hash VARCHAR(66) NOT NULL,
  block_number BIGINT,
  event_timestamp TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade event tables created before ARIWA token buy/sell rules existed.
ALTER TABLE marketplace_point_events
  DROP CONSTRAINT IF EXISTS marketplace_point_events_activity_check;
ALTER TABLE marketplace_point_events
  ADD CONSTRAINT marketplace_point_events_activity_check
  CHECK (activity IN ('sale', 'sell', 'token_buy', 'token_sell', 'listing', 'offer', 'collection_offer', 'transfer', 'mint'));

CREATE INDEX IF NOT EXISTS marketplace_point_events_wallet_idx
  ON marketplace_point_events (wallet, event_timestamp DESC);

CREATE INDEX IF NOT EXISTS marketplace_point_events_interval_idx
  ON marketplace_point_events (wallet, scope, activity, event_timestamp DESC);

CREATE INDEX IF NOT EXISTS marketplace_point_events_scope_idx
  ON marketplace_point_events (scope, created_at DESC);

CREATE INDEX IF NOT EXISTS marketplace_point_events_tx_idx
  ON marketplace_point_events (tx_hash);

-- Per-wallet, per-scope totals. A view keeps balances consistent with the
-- append-only ledger and avoids read-modify-write increments.
CREATE OR REPLACE VIEW marketplace_point_balances AS
SELECT
  lower(wallet) AS wallet,
  scope,
  SUM(points)::BIGINT AS points,
  COUNT(*)::BIGINT AS events
FROM marketplace_point_events
GROUP BY lower(wallet), scope;

ALTER VIEW marketplace_point_balances SET (security_invoker = TRUE);

-- ─── Sync state (throttles public refreshes) ──────────────────────────
CREATE TABLE IF NOT EXISTS marketplace_point_sync (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO marketplace_point_sync (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- ─── Access: server routes (service role) only ────────────────────────
ALTER TABLE marketplace_point_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_point_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_point_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_point_sync ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE marketplace_point_scopes FROM anon, authenticated;
REVOKE ALL ON TABLE marketplace_point_rules FROM anon, authenticated;
REVOKE ALL ON TABLE marketplace_point_events FROM anon, authenticated;
REVOKE ALL ON TABLE marketplace_point_sync FROM anon, authenticated;
REVOKE ALL ON TABLE marketplace_point_balances FROM anon, authenticated;

GRANT ALL ON TABLE marketplace_point_scopes TO service_role;
GRANT ALL ON TABLE marketplace_point_rules TO service_role;
GRANT ALL ON TABLE marketplace_point_events TO service_role;
GRANT ALL ON TABLE marketplace_point_sync TO service_role;
GRANT SELECT ON TABLE marketplace_point_balances TO service_role;
GRANT ALL ON SEQUENCE marketplace_point_events_id_seq TO service_role;
