-- Migration: 20261221_marketplace_points_leaderboard.sql
-- Combined wallet points leaderboard.
--
-- Points are displayed as one balance per wallet, so this aggregates the
-- ARIWA and other-collection scopes together. Ties are broken by who reached
-- the total first, then by address, so the order is stable across requests.
--
-- Run in the Supabase SQL editor after 20261220_marketplace_points.sql.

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
  WITH wallet_totals AS (
    SELECT
      lower(wallet) AS wallet_address,
      SUM(points)::BIGINT AS total_points,
      MIN(created_at) AS first_awarded_at
    FROM marketplace_point_events
    GROUP BY lower(wallet)
  ),
  ranked AS (
    SELECT
      ROW_NUMBER() OVER (
        ORDER BY total_points DESC, first_awarded_at ASC, wallet_address ASC
      ) AS position,
      wallet_address,
      total_points,
      COUNT(*) OVER () AS wallet_count
    FROM wallet_totals
  )
  SELECT
    r.position AS rank,
    r.wallet_address AS wallet,
    r.total_points AS points,
    r.wallet_count AS total_count
  FROM ranked r
  ORDER BY r.position
  LIMIT GREATEST(COALESCE(limit_count, 10), 1)
  OFFSET GREATEST(COALESCE(offset_count, 0), 0);
$$;

REVOKE ALL ON FUNCTION marketplace_points_leaderboard(INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION marketplace_points_leaderboard(INTEGER, INTEGER) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION marketplace_points_leaderboard(INTEGER, INTEGER) TO service_role;
