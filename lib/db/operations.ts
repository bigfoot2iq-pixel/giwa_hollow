/**
 * Multi-step database operations, called through `db.rpc(name, args)`. They
 * were Postgres functions before the move to D1 and keep those names, arguments
 * and results. D1 has no interactive transactions, so anything that must not
 * race is decided inside a single statement.
 */
import type { PointsIngestEvent } from "../marketplace/snapshot.ts";
import { fromRow, toTimestamp, type D1Database } from "./d1.ts";
import { ingestPoints, pointsExport, pointsLeaderboard, pointsSnapshot } from "./points.ts";

type Row = Record<string, unknown>;

const now = () => toTimestamp(new Date());

async function all(d1: D1Database, sql: string, ...values: unknown[]): Promise<Row[]> {
  return (await d1.prepare(sql).bind(...values).all()).results;
}

async function gameUser(d1: D1Database, wallet: string): Promise<{ id: string; score: number } | null> {
  const [row] = await all(d1, "SELECT id, game_score FROM litvm_raffle_game_users WHERE wallet_address = ?", wallet);
  return row ? { id: String(row.id), score: Number(row.game_score ?? 0) } : null;
}

/** Store the score when it beats the player's best. Returns the best score and its rank. */
async function raiseScore(d1: D1Database, userId: string, score: number) {
  const [updated, best] = await d1.batch([
    d1
      .prepare(
        "UPDATE litvm_raffle_game_users SET game_score = ?1, updated_at = ?2 WHERE id = ?3 AND COALESCE(game_score, 0) < ?1 RETURNING id",
      )
      .bind(score, now(), userId),
    d1
      .prepare(
        `SELECT COALESCE(u.game_score, 0) AS score,
           (SELECT COUNT(*) FROM litvm_raffle_game_users o WHERE o.game_score > 0 AND o.game_score > COALESCE(u.game_score, 0)) + 1 AS rank
         FROM litvm_raffle_game_users u WHERE u.id = ?`,
      )
      .bind(userId),
  ]);
  return {
    updated: updated.results.length > 0,
    score: Number(best.results[0]?.score ?? score),
    rank: Number(best.results[0]?.rank ?? 1),
  };
}

const EXPIRE_SESSIONS_SQL = `
  UPDATE litvm_raffle_game_sessions SET status = 'expired', completed_at = ?1
  WHERE user_id = ?2 AND status = 'active' AND expires_at < ?1`;

/** Adds to each wallet's entry total, creating missing wallets. */
async function addUserEntries(d1: D1Database, wallets: string[], counts: number[]): Promise<null> {
  const totals = new Map<string, number>();
  wallets.forEach((wallet, i) => totals.set(wallet, (totals.get(wallet) ?? 0) + Number(counts[i] ?? 0)));
  if (!totals.size) return null;
  await all(
    d1,
    `INSERT INTO litvm_raffle_users (wallet_address, total_entries)
     SELECT value ->> 0, value ->> 1 FROM json_each(?1) WHERE true
     ON CONFLICT (wallet_address) DO UPDATE SET total_entries = total_entries + excluded.total_entries, updated_at = ?2`,
    JSON.stringify([...totals]),
    now(),
  );
  return null;
}

export const OPERATIONS = {
  /* ---- Raffles ---- */

  async litvm_raffle_increment_user_entries(d1: D1Database, args: { p_wallet: string; p_count: number }) {
    return addUserEntries(d1, [args.p_wallet], [args.p_count]);
  },

  async litvm_raffle_increment_user_entries_bulk(d1: D1Database, args: { p_wallets: string[]; p_counts: number[] }) {
    return addUserEntries(d1, args.p_wallets ?? [], args.p_counts ?? []);
  },

  async litvm_raffle_increment_user_wins(d1: D1Database, args: { p_wallet: string }) {
    await all(
      d1,
      `INSERT INTO litvm_raffle_users (wallet_address, total_wins) VALUES (?1, 1)
       ON CONFLICT (wallet_address) DO UPDATE SET total_wins = total_wins + 1, updated_at = ?2`,
      args.p_wallet,
      now(),
    );
    return null;
  },

  async litvm_raffle_get_admin_stats(d1: D1Database) {
    return all(
      d1,
      `SELECT
         (SELECT COUNT(*) FROM litvm_raffle_raffles) AS total_raffles,
         (SELECT COUNT(*) FROM litvm_raffle_raffles WHERE start_date <= ?1 AND end_date > ?1) AS active_raffles,
         (SELECT COALESCE(SUM(entry_count), 0) FROM litvm_raffle_entries) AS total_entries,
         (SELECT COUNT(*) FROM litvm_raffle_users) AS total_users`,
      now(),
    );
  },

  async litvm_raffle_entry_counts(d1: D1Database, args: { p_raffle_ids: string[] }) {
    return all(
      d1,
      `SELECT raffle_id, COUNT(*) AS participants FROM litvm_raffle_entries
       WHERE raffle_id IN (SELECT value FROM json_each(?)) GROUP BY raffle_id`,
      JSON.stringify(args.p_raffle_ids),
    );
  },

  /** Participants and prizes for a page of raffles; every id asked for is answered. */
  async litvm_raffle_page_meta(d1: D1Database, args: { p_raffle_ids: string[] }) {
    const ids = JSON.stringify(args.p_raffle_ids);
    const [counts, prizes] = await d1.batch([
      d1
        .prepare(
          `SELECT i.value AS raffle_id, COALESCE(
             (SELECT r.participants_display FROM litvm_raffle_raffles r WHERE r.id = i.value),
             (SELECT COUNT(*) FROM litvm_raffle_entries e WHERE e.raffle_id = i.value)) AS participants
           FROM json_each(?) i`,
        )
        .bind(ids),
      d1
        .prepare(
          `SELECT raffle_id, prize_type, prize_token_address, prize_amount, prize_token_id FROM litvm_raffle_prizes
           WHERE raffle_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`,
        )
        .bind(ids),
    ]);
    return counts.results.map((row) => ({
      ...row,
      prizes: prizes.results
        .filter((prize) => prize.raffle_id === row.raffle_id)
        .map((prize) => ({
          prize_type: prize.prize_type,
          prize_token_address: prize.prize_token_address,
          prize_amount: prize.prize_amount,
          prize_token_id: prize.prize_token_id,
        })),
    }));
  },

  /* ---- Game ---- */

  async upsert_litvm_raffle_game_user(d1: D1Database, args: { wallet: string; wallet_type?: string }) {
    const [row] = await all(
      d1,
      `INSERT INTO litvm_raffle_game_users (wallet_address, wallet_type) VALUES (?1, ?2)
       ON CONFLICT (wallet_address) DO UPDATE SET updated_at = ?3 RETURNING *`,
      args.wallet,
      args.wallet_type ?? "evm",
      now(),
    );
    return fromRow(row);
  },

  async litvm_raffle_update_game_score(d1: D1Database, args: { user_wallet: string; new_score: number }) {
    const user = await gameUser(d1, args.user_wallet);
    if (!user) return { success: false, updated: false, current_score: 0, rank: null, message: "User not found" };
    const best = await raiseScore(d1, user.id, args.new_score);
    return {
      success: true,
      updated: best.updated,
      current_score: best.score,
      rank: best.rank,
      message: best.updated ? "New high score achieved!" : "Score not updated - current score is higher",
    };
  },

  async litvm_raffle_get_leaderboard(d1: D1Database, args: { limit_count?: number; offset_count?: number }) {
    const offset = Math.max(args.offset_count ?? 0, 0);
    const [page, total] = await d1.batch([
      d1
        .prepare(
          `SELECT wallet_address, username, image_url, x_avatar_url, game_score, is_registered
           FROM litvm_raffle_game_users WHERE game_score > 0
           ORDER BY game_score DESC, updated_at ASC LIMIT ? OFFSET ?`,
        )
        .bind(args.limit_count ?? 10, offset),
      d1.prepare("SELECT COUNT(*) AS n FROM litvm_raffle_game_users WHERE game_score > 0"),
    ]);
    const count = Number(total.results[0].n);
    return page.results.map((row, index) => ({ rank: offset + index + 1, ...fromRow(row), total_count: count }));
  },

  async litvm_raffle_create_game_session(d1: D1Database, args: { user_wallet: string; payment_tx_hash: string }) {
    const user = await gameUser(d1, args.user_wallet);
    if (!user) return { success: false, error: "User not found" };
    const at = now();
    const [used] = await all(d1, "SELECT 1 FROM litvm_raffle_game_sessions WHERE tx_hash = ?", args.payment_tx_hash);
    if (used) return { success: false, error: "Transaction already used" };

    // Conditional insert: two requests at once cannot both open a session.
    const [, active, created] = await d1.batch([
      d1.prepare(EXPIRE_SESSIONS_SQL).bind(at, user.id),
      d1
        .prepare("SELECT id FROM litvm_raffle_game_sessions WHERE user_id = ? AND status = 'active' AND expires_at > ? LIMIT 1")
        .bind(user.id, at),
      d1
        .prepare(
          `INSERT INTO litvm_raffle_game_sessions (user_id, tx_hash)
           SELECT ?1, ?2 WHERE NOT EXISTS (
             SELECT 1 FROM litvm_raffle_game_sessions WHERE user_id = ?1 AND status = 'active' AND expires_at > ?3)
           ON CONFLICT (tx_hash) DO NOTHING
           RETURNING id, expires_at`,
        )
        .bind(user.id, args.payment_tx_hash, at),
    ]);
    if (active.results[0]) {
      return { success: false, error: "Active session already exists", session_id: active.results[0].id };
    }
    const session = created.results[0];
    if (!session) return { success: false, error: "Transaction already used" };
    return { success: true, session_id: session.id, expires_at: session.expires_at };
  },

  async litvm_raffle_get_active_session(d1: D1Database, args: { p_user_wallet: string }) {
    const user = await gameUser(d1, args.p_user_wallet);
    if (!user) return { success: true, has_active_session: false, reason: "User not found" };
    const at = now();
    const [, active] = await d1.batch([
      d1.prepare(EXPIRE_SESSIONS_SQL).bind(at, user.id),
      d1
        .prepare(
          `SELECT id, expires_at, created_at FROM litvm_raffle_game_sessions
           WHERE user_id = ? AND status = 'active' AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
        )
        .bind(user.id, at),
    ]);
    const session = active.results[0];
    if (!session) return { success: true, has_active_session: false };
    return {
      success: true,
      has_active_session: true,
      session_id: session.id,
      expires_at: session.expires_at,
      created_at: session.created_at,
    };
  },

  async litvm_raffle_complete_game_session(
    d1: D1Database,
    args: { p_session_id: string; p_user_wallet: string; p_final_score: number },
  ) {
    const user = await gameUser(d1, args.p_user_wallet);
    if (!user) return { success: false, error: "User not found" };
    const [session] = await all(
      d1,
      "SELECT status, expires_at FROM litvm_raffle_game_sessions WHERE id = ? AND user_id = ?",
      args.p_session_id,
      user.id,
    );
    if (!session) return { success: false, error: "Session not found or does not belong to user" };
    if (session.status !== "active") return { success: false, error: "Session is not active", status: session.status };
    const at = now();
    if (String(session.expires_at) < at) {
      await all(d1, EXPIRE_SESSIONS_SQL, at, user.id);
      return { success: false, error: "Session has expired" };
    }

    // Of two simultaneous submissions only one finds the session still active.
    const completed = await all(
      d1,
      `UPDATE litvm_raffle_game_sessions SET status = 'completed', final_score = ?, completed_at = ?
       WHERE id = ? AND status = 'active' RETURNING id`,
      args.p_final_score,
      at,
      args.p_session_id,
    );
    if (!completed.length) return { success: false, error: "Session is not active", status: "completed" };

    const best = await raiseScore(d1, user.id, args.p_final_score);
    return {
      success: true,
      session_completed: true,
      score_updated: best.updated,
      final_score: args.p_final_score,
      high_score: best.score,
      rank: best.rank,
      message: best.updated
        ? "New high score achieved!"
        : "Session completed. Score not updated - current high score is higher.",
    };
  },

  /* ---- Marketplace points ---- */

  async marketplace_points_ingest(d1: D1Database, args: { events: PointsIngestEvent[] }) {
    return ingestPoints(d1, args.events);
  },

  async marketplace_points_leaderboard(d1: D1Database, args: { limit_count?: number; offset_count?: number }) {
    return pointsLeaderboard(d1, args.limit_count ?? 10, args.offset_count ?? 0);
  },

  async marketplace_points_export(d1: D1Database) {
    return pointsExport(d1);
  },

  async marketplace_points_snapshot(d1: D1Database) {
    return pointsSnapshot(d1);
  },
};

export type OperationName = keyof typeof OPERATIONS;
