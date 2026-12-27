/**
 * Marketplace points operations on D1: awarding, the leaderboard and the public
 * snapshot. Shared by the API routes and the marketplace indexer (a Durable
 * Object), so it imports nothing but D1 basics and types.
 */
import type { PointsIngestEvent, PointsSnapshot } from "../marketplace/snapshot.ts";
import { toTimestamp, type D1Database, type DbError } from "./d1.ts";

const WALLET = /^0x[0-9a-f]{40}$/;
const ZERO_WALLET = /^0x0{40}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
/** Clock difference tolerated between the chain and us. */
const FUTURE_SECONDS = 300;

const LEADERBOARD_SQL = `
  SELECT wallet, points FROM marketplace_point_wallets
  ORDER BY points DESC, first_awarded_at ASC, wallet ASC LIMIT ? OFFSET ?`;
const TOTAL_SQL = "SELECT wallets FROM marketplace_point_stats WHERE id = 1";

function isValid(event: PointsIngestEvent): boolean {
  return (
    Boolean(event) &&
    typeof event.event_key === "string" && event.event_key !== "" &&
    Number.isSafeInteger(event.timestamp) && event.timestamp > 0 && event.timestamp < 1e11 &&
    typeof event.wallet === "string" && WALLET.test(event.wallet) && !ZERO_WALLET.test(event.wallet) &&
    typeof event.collection === "string" && WALLET.test(event.collection) &&
    typeof event.tx_hash === "string" && TX_HASH.test(event.tx_hash)
  );
}

/**
 * Score a batch of raw events and append the awards. A wallet earns an activity
 * once per interval in its pool. Malformed events are skipped: one bad row must
 * not block the indexer's queue forever. Idempotent, so a batch can be resent.
 * Returns the number of awards.
 */
export async function ingestPoints(
  d1: D1Database,
  events: readonly PointsIngestEvent[],
  now = Math.floor(Date.now() / 1000),
): Promise<number> {
  if (!Array.isArray(events)) {
    throw { code: "22023", message: "events must be an array", details: null, hint: null } satisfies DbError;
  }
  const { results: ruleRows } = await d1
    .prepare(
      `SELECT r.id, r.scope, r.activity, r.points, s.window_hours * 3600 AS seconds
       FROM marketplace_point_rules r JOIN marketplace_point_scopes s ON s.scope = r.scope
       WHERE s.enabled = 1 AND r.enabled = 1 AND r.points > 0`,
    )
    .all();
  const rules = new Map(
    (ruleRows as { id: string; scope: string; activity: string; points: number; seconds: number }[]).map((rule) => [
      `${rule.scope}:${rule.activity}`,
      rule,
    ]),
  );

  const candidates = [];
  for (const raw of events) {
    const event = raw && { ...raw, wallet: String(raw.wallet).toLowerCase(), collection: String(raw.collection).toLowerCase() };
    if (!isValid(event)) continue;
    const rule = rules.get(`${event.scope}:${event.activity}`);
    if (!rule || event.timestamp < now - rule.seconds || event.timestamp > now + FUTURE_SECONDS) continue;
    candidates.push({ event, rule, key: `${event.wallet}:${event.scope}:${event.activity}` });
  }
  candidates.sort(
    (a, b) =>
      a.event.timestamp - b.event.timestamp ||
      (a.event.event_key < b.event.event_key ? -1 : a.event.event_key > b.event.event_key ? 1 : 0),
  );

  const awards: Record<string, unknown>[] = [];
  if (candidates.length) {
    const keys = [...new Map(candidates.map(({ key, event }) => [key, [event.wallet, event.scope, event.activity]])).values()];
    const { results } = await d1
      .prepare(
        `SELECT value ->> 0 || ':' || (value ->> 1) || ':' || (value ->> 2) AS award_key,
           (SELECT MAX(e.event_timestamp) FROM marketplace_point_events e
            WHERE e.wallet = value ->> 0 AND e.scope = value ->> 1 AND e.activity = value ->> 2) AS last_at
         FROM json_each(?)`,
      )
      .bind(JSON.stringify(keys))
      .all();
    const lastAwards = new Map<string, number>();
    for (const row of results) {
      if (row.last_at) lastAwards.set(String(row.award_key), Math.floor(Date.parse(String(row.last_at)) / 1000));
    }

    for (const { event, rule, key } of candidates) {
      const last = lastAwards.get(key);
      if (last !== undefined && event.timestamp - last < rule.seconds) continue;
      lastAwards.set(key, event.timestamp);
      awards.push({
        event_key: event.event_key,
        wallet: event.wallet,
        scope: event.scope,
        activity: event.activity,
        collection: event.collection,
        token_id: event.token_id ?? null,
        points: rule.points,
        rule_id: rule.id,
        tx_hash: event.tx_hash,
        block_number: Number.isSafeInteger(event.block_number) ? event.block_number : null,
        event_timestamp: toTimestamp(event.timestamp * 1000),
        // An award after this moment blocks the event.
        blocked_after: toTimestamp((event.timestamp - rule.seconds) * 1000),
      });
    }
  }

  const syncedAt = toTimestamp(new Date());
  const statements = [
    d1
      .prepare(
        `INSERT INTO marketplace_point_sync (id, last_synced_at, last_error, updated_at) VALUES (1, ?1, NULL, ?1)
         ON CONFLICT (id) DO UPDATE SET last_synced_at = excluded.last_synced_at, last_error = NULL, updated_at = excluded.updated_at`,
      )
      .bind(syncedAt),
  ];
  if (awards.length) {
    const columns = Object.keys(awards[0]).filter((column) => column !== "blocked_after");
    // The interval is checked again inside the write, so the indexer and an
    // admin sync running at the same time can never award one interval twice.
    statements.push(
      d1
        .prepare(
          `INSERT INTO marketplace_point_events (${columns.join(", ")})
           SELECT ${columns.map((column) => `a.value ->> '${column}'`).join(", ")}
           FROM json_each(?) a
           WHERE NOT EXISTS (
             SELECT 1 FROM marketplace_point_events e
             WHERE e.wallet = a.value ->> 'wallet' AND e.scope = a.value ->> 'scope'
               AND e.activity = a.value ->> 'activity' AND e.event_timestamp > a.value ->> 'blocked_after')
           ORDER BY a.key
           ON CONFLICT (event_key) DO NOTHING
           RETURNING id`,
        )
        .bind(JSON.stringify(awards)),
    );
  }
  const written = await d1.batch(statements);
  return written[1]?.results.length ?? 0;
}

export async function pointsLeaderboard(
  d1: D1Database,
  limit: number,
  offset: number,
): Promise<{ rank: number; wallet: string; points: number; total_count: number }[]> {
  const start = Math.max(Math.trunc(offset) || 0, 0);
  const [page, total] = await d1.batch([
    d1.prepare(LEADERBOARD_SQL).bind(Math.max(Math.trunc(limit) || 10, 1), start),
    d1.prepare(TOTAL_SQL),
  ]);
  const count = Number(total.results[0]?.wallets ?? 0);
  return page.results.map((row, index) => ({
    rank: start + index + 1,
    wallet: String(row.wallet),
    points: Number(row.points),
    total_count: count,
  }));
}

const EXPORT_PAGE = 5000;

/**
 * Every wallet with its total points, in leaderboard order. Pages by wallet
 * rather than by rank: ranks move while awards land, and an offset would then
 * skip or repeat wallets.
 */
export async function pointsExport(
  d1: D1Database,
  pageSize = EXPORT_PAGE,
): Promise<{ rank: number; wallet: string; points: number }[]> {
  const wallets: { wallet: string; points: number; first: string }[] = [];
  let after = "";
  for (;;) {
    const { results } = await d1
      .prepare(
        "SELECT wallet, points, first_awarded_at FROM marketplace_point_wallets WHERE wallet > ? ORDER BY wallet LIMIT ?",
      )
      .bind(after, pageSize)
      .all();
    for (const row of results) {
      wallets.push({ wallet: String(row.wallet), points: Number(row.points), first: String(row.first_awarded_at) });
    }
    if (results.length < pageSize) break;
    after = wallets[wallets.length - 1].wallet;
  }
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  // Same order as LEADERBOARD_SQL.
  wallets.sort((a, b) => b.points - a.points || order(a.first, b.first) || order(a.wallet, b.wallet));
  return wallets.map(({ wallet, points }, index) => ({ rank: index + 1, wallet, points }));
}

/** Everything in the public points.json except its version and time. */
export async function pointsSnapshot(d1: D1Database): Promise<Omit<PointsSnapshot, "v" | "generatedAt">> {
  const [scopes, rules, leaders, total] = await d1.batch([
    d1.prepare("SELECT scope, enabled, window_hours, updated_at FROM marketplace_point_scopes ORDER BY scope"),
    d1.prepare(
      "SELECT id, scope, activity, points, enabled, created_at, updated_at FROM marketplace_point_rules ORDER BY created_at, scope, activity",
    ),
    d1.prepare(LEADERBOARD_SQL).bind(100, 0),
    d1.prepare(TOTAL_SQL),
  ]);
  return {
    scopes: scopes.results.map((row) => ({
      scope: String(row.scope),
      enabled: row.enabled !== 0,
      windowHours: Number(row.window_hours),
      updatedAt: String(row.updated_at),
    })),
    rules: rules.results.map((row) => ({
      id: String(row.id),
      scope: String(row.scope),
      activity: String(row.activity),
      points: Number(row.points),
      enabled: row.enabled !== 0,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    })),
    leaderboard: leaders.results.map((row, index) => ({
      rank: index + 1,
      wallet: String(row.wallet),
      points: Number(row.points),
    })),
    total: Number(total.results[0]?.wallets ?? 0),
  };
}
