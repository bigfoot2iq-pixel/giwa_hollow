import test from "node:test";
import assert from "node:assert/strict";
import { createDbClient } from "./client.ts";
import { toTimestamp } from "./d1.ts";
import { ingestPoints, pointsExport, pointsLeaderboard, pointsSnapshot } from "./points.ts";
import { testDatabase } from "./testing.ts";

const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

const RAFFLE = {
  title: "Ariwa", slug: "ariwa-1", description: "d", image_url: null, tokens_required: 1,
  max_entries_per_user: 5, max_participants: 100, chain_raffle_id: 1,
  start_date: "2026-01-01T00:00:00Z", end_date: "2026-02-01T00:00:00+00:00", tx_hash: undefined,
};

async function withRaffle() {
  const { d1, sqlite } = testDatabase();
  const db = createDbClient(d1);
  const { data: raffle, error } = await db.from("litvm_raffle_raffles").insert(RAFFLE).select().single();
  assert.equal(error, null);
  return { d1, db, sqlite, raffle };
}

test("timestamps are stored in one comparable form", () => {
  assert.equal(toTimestamp("2026-12-18T06:10:46.088222+00:00"), "2026-12-18T06:10:46.088222Z");
  assert.equal(toTimestamp("2026-12-18T06:10:46+00:00"), "2026-12-18T06:10:46.000000Z");
  assert.equal(toTimestamp("2026-12-18T06:10:46.5Z"), "2026-12-18T06:10:46.500000Z");
  assert.equal(toTimestamp("2026-12-18T07:10:46+01:00"), "2026-12-18T06:10:46.000000Z");
  assert.throws(() => toTimestamp("nope"));
});

test("insert returns defaults; single and maybeSingle report the row count", async () => {
  const { db, raffle } = await withRaffle();
  assert.match(raffle.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(raffle.start_date, "2026-01-01T00:00:00.000000Z");
  assert.equal(raffle.tx_hash, null);

  const none = db.from("litvm_raffle_raffles").select("id").eq("slug", "x");
  const missing = await none.single();
  assert.equal(missing.error?.code, "PGRST116");
  const maybe = await db.from("litvm_raffle_raffles").select("id").eq("slug", "x").maybeSingle();
  assert.deepEqual([maybe.data, maybe.error], [null, null]);
});

test("errors carry the codes the routes check, and never throw", async () => {
  const { db } = await withRaffle();
  assert.equal((await db.from("litvm_raffle_raffles").insert({ ...RAFFLE, slug: "b" })).error?.code, "23505");
  assert.equal((await db.from("litvm_raffle_raffles").insert({ ...RAFFLE, slug: "b", chain_raffle_id: 2, end_date: "2025-01-01" })).error?.code, "23514");
  assert.equal((await db.from("nope").select("*")).error?.code, "42P01");
  assert.equal((await db.from("litvm_raffle_raffles").select("nope")).error?.code, "42703");
  assert.equal((await db.from("litvm_raffle_raffles; drop").select("*")).error?.code, "XX000");
  assert.equal((await db.rpc("nope")).error?.code, "PGRST202");
});

test("filters, ordering, paging and counts", async () => {
  const { db, raffle } = await withRaffle();
  // More rows than D1's 100 bound parameters would allow one by one.
  const rows = Array.from({ length: 250 }, (_, i) => ({
    raffle_id: raffle.id, wallet_address: wallet(i + 1), tokens_spent: 1, entry_count: (i % 3) + 1, tx_hash: tx(i + 1),
  }));
  assert.equal((await db.from("litvm_raffle_entries").insert(rows)).error, null);

  const page = await db.from("litvm_raffle_entries").select("wallet_address, entry_count", { count: "exact" })
    .eq("raffle_id", raffle.id).order("entry_count", { ascending: false }).range(10, 19);
  assert.equal(page.data?.length, 10);
  assert.equal(page.count, 250);
  assert.deepEqual(Object.keys(page.data![0]), ["wallet_address", "entry_count"]);

  const head = await db.from("litvm_raffle_entries").select("id", { count: "exact", head: true }).eq("raffle_id", raffle.id);
  assert.deepEqual([head.data, head.count], [null, 250]);
  const many = await db.from("litvm_raffle_entries").select("id").in("wallet_address", rows.map((r) => r.wallet_address));
  assert.equal(many.data?.length, 250);
  const like = await db.from("litvm_raffle_entries").select("id").ilike("wallet_address", `%${wallet(171).slice(-4).toUpperCase()}`);
  assert.equal(like.data?.length, 1);

  const open = (at: string) => db.from("litvm_raffle_raffles").select("id").lte("start_date", at).gt("end_date", at).not("chain_raffle_id", "is", null);
  assert.equal((await open("2026-01-15T00:00:00.000Z")).data?.length, 1);
  assert.equal((await open("2026-02-01T00:00:00.000Z")).data?.length, 0);
});

test("a failed bulk insert writes nothing", async () => {
  const { db, raffle } = await withRaffle();
  const row = (n: number, hash: number) => ({ raffle_id: raffle.id, wallet_address: wallet(n), tokens_spent: 1, entry_count: 1, tx_hash: tx(hash) });
  assert.equal((await db.from("litvm_raffle_entries").insert([row(1, 1), row(2, 1)])).error?.code, "23505");
  assert.equal((await db.from("litvm_raffle_entries").select("id")).data?.length, 0);
});

test("relations, booleans and JSON come back as objects", async () => {
  const { db, raffle } = await withRaffle();
  await db.from("litvm_raffle_winners").insert({ raffle_id: raffle.id, wallet_address: wallet(1) });
  const { data } = await db.from("litvm_raffle_winners").select(`*,
        raffle:litvm_raffle_raffles(id, slug, title)`).eq("wallet_address", wallet(1));
  assert.deepEqual(data![0].raffle, { id: raffle.id, slug: "ariwa-1", title: "Ariwa" });
  assert.equal(data![0].raffle_id, raffle.id);

  await db.from("litvm_raffle_admin_logs").insert({ admin_wallet: "a", action: "x", details: { n: 1, list: ["a"] } });
  assert.deepEqual((await db.from("litvm_raffle_admin_logs").select("*").single()).data.details, { n: 1, list: ["a"] });
  assert.equal((await db.from("marketplace_point_scopes").select("*").eq("scope", "ariwa").single()).data.enabled, true);
});

test("update, upsert and or()", async () => {
  const { db, raffle, sqlite } = await withRaffle();
  sqlite.exec("UPDATE litvm_raffle_raffles SET updated_at = '2020-01-01T00:00:00.000000Z'");
  const updated = await db.from("litvm_raffle_raffles").update({ title: "New" }).eq("id", raffle.id).select().single();
  assert.equal(updated.data.title, "New");
  assert.ok(updated.data.updated_at > "2026");

  await db.from("litvm_raffle_config").upsert({ key: "k", value: "1" }, { onConflict: "key" });
  const config = await db.from("litvm_raffle_config").upsert({ key: "k", value: "2" }, { onConflict: "key" }).select().single();
  assert.equal(config.data.value, "2");

  const claim = (cutoff: string) => db.from("marketplace_point_sync").update({ last_synced_at: "2026-01-01T00:00:30.000Z" })
    .eq("id", 1).or(`last_synced_at.is.null,last_synced_at.lt.${cutoff}`).select("id");
  assert.equal((await claim("2026-01-01T00:00:00.000Z")).data?.length, 1);
  assert.equal((await claim("2026-01-01T00:00:00.000Z")).data?.length, 0);
  assert.equal((await claim("2026-01-01T00:01:00.500Z")).data?.length, 1);
});

test("deleting a raffle removes its rows and keeps transactions", async () => {
  const { db, raffle } = await withRaffle();
  await db.from("litvm_raffle_prizes").insert({ raffle_id: raffle.id, prize_type: "erc20", prize_token_address: wallet(1), prize_amount: "1" });
  await db.from("litvm_raffle_transactions").insert({ wallet_address: wallet(1), type: "raffle_entry", amount: "1", tx_hash: tx(1), raffle_id: raffle.id });
  const { data: meta } = await db.rpc("litvm_raffle_page_meta", { p_raffle_ids: [raffle.id, "other"] });
  assert.deepEqual(meta.map((m: { participants: number; prizes: unknown[] }) => [m.participants, m.prizes.length]), [[0, 1], [0, 0]]);
  await db.from("litvm_raffle_raffles").delete().eq("id", raffle.id);
  assert.equal((await db.from("litvm_raffle_prizes").select("id")).data?.length, 0);
  assert.equal((await db.from("litvm_raffle_transactions").select("*").single()).data.raffle_id, null);
});

test("user totals add up, also for a wallet listed twice", async () => {
  const { db } = await withRaffle();
  await db.rpc("litvm_raffle_increment_user_entries", { p_wallet: wallet(1), p_count: 2 });
  await db.rpc("litvm_raffle_increment_user_entries_bulk", { p_wallets: [wallet(1), wallet(2), wallet(1)], p_counts: [1, 5, 1] });
  await db.rpc("litvm_raffle_increment_user_wins", { p_wallet: wallet(1) });
  const { data } = await db.from("litvm_raffle_users").select("total_entries, total_wins").order("wallet_address");
  assert.deepEqual(data, [{ total_entries: 4, total_wins: 1 }, { total_entries: 5, total_wins: 0 }]);
  const { data: stats } = await db.rpc("litvm_raffle_get_admin_stats");
  assert.deepEqual(stats, [{ total_raffles: 1, active_raffles: 0, total_entries: 0, total_users: 2 }]);
});

test("game sessions: one at a time, one score each", async () => {
  const { db, sqlite } = await withRaffle();
  const player = `0x${"aB".repeat(20)}`;
  const { data: user } = await db.rpc("upsert_litvm_raffle_game_user", { wallet: player });
  assert.equal(user.is_registered, false);
  assert.ok((await db.rpc("upsert_litvm_raffle_game_user", { wallet: "bad" })).error);

  const start = (n: number) => db.rpc("litvm_raffle_create_game_session", { user_wallet: player, payment_tx_hash: tx(n) });
  const [a, b] = await Promise.all([start(1), start(2)]);
  assert.deepEqual([a.data.success, b.data.success].sort(), [false, true]);
  const { data: active } = await db.rpc("litvm_raffle_get_active_session", { p_user_wallet: player });
  assert.equal(active.has_active_session, true);

  const finish = () => db.rpc("litvm_raffle_complete_game_session", { p_session_id: active.session_id, p_user_wallet: player, p_final_score: 50 });
  const results = await Promise.all([finish(), finish()]);
  assert.equal(results.filter((r) => r.data.success).length, 1);
  assert.equal((await start(1)).data.error, "Transaction already used");

  assert.equal((await db.rpc("litvm_raffle_update_game_score", { user_wallet: player, new_score: 40 })).data.updated, false);
  const better = await db.rpc("litvm_raffle_update_game_score", { user_wallet: player, new_score: 60 });
  assert.deepEqual([better.data.current_score, better.data.rank], [60, 1]);
  const { data: board } = await db.rpc("litvm_raffle_get_leaderboard", { limit_count: 10, offset_count: 0 });
  assert.deepEqual([board[0].rank, board[0].game_score, board[0].total_count, board[0].is_registered], [1, 60, 1, false]);

  const next = await start(3);
  assert.equal(next.data.success, true);
  sqlite.exec("UPDATE litvm_raffle_game_sessions SET expires_at = '2020-01-01T00:00:00.000000Z' WHERE status = 'active'");
  const late = await db.rpc("litvm_raffle_complete_game_session", { p_session_id: next.data.session_id, p_user_wallet: player, p_final_score: 99 });
  assert.equal(late.data.error, "Session has expired");
});

test("points: once per interval, idempotent, malformed events skipped", async () => {
  const { d1, sqlite } = testDatabase();
  const NOW = 1_800_000_000;
  const HOUR = 3600;
  const event = (n: number, at: number, extra: object = {}) => ({
    event_key: `${tx(n)}:0:sale`, scope: "ariwa" as const, activity: "sale", wallet: wallet(1), collection: wallet(9),
    token_id: "7", tx_hash: tx(n), block_number: n, timestamp: at, ...extra,
  });
  const batch = [
    event(2, NOW - 2 * HOUR), // same interval as the next one, which is earlier
    event(1, NOW - 3 * HOUR),
    event(3, NOW - 30 * HOUR), // older than the interval
    event(4, NOW + 2 * HOUR), // future
    event(5, NOW - HOUR, { wallet: wallet(2) }),
    event(6, NOW - HOUR, { activity: "sell" }),
    event(7, NOW - HOUR, { activity: "listing" }), // no rule
    event(8, NOW - HOUR, { wallet: "0xbad" }),
    event(9, NOW - HOUR, { wallet: wallet(0) }),
    null as never,
  ];
  assert.equal(await ingestPoints(d1, batch, NOW), 3);
  assert.equal(await ingestPoints(d1, batch, NOW), 0);
  assert.deepEqual(
    sqlite.prepare("SELECT event_key FROM marketplace_point_events ORDER BY id").all().map((r) => String(r.event_key).slice(60, 66)),
    [tx(1), tx(5), tx(6)].map((t) => `${t}:0:sale`.slice(60, 66)),
  );
  // The next interval counts from the first award.
  assert.equal(await ingestPoints(d1, [event(10, NOW + 21 * HOUR)], NOW + 21 * HOUR), 1);

  const snapshot = await pointsSnapshot(d1);
  assert.deepEqual(snapshot.leaderboard, [
    { rank: 1, wallet: wallet(1), points: 500 },
    { rank: 2, wallet: wallet(2), points: 200 },
  ]);
  assert.equal(snapshot.total, 2);
  assert.equal(snapshot.rules.length, 6);
  assert.equal(snapshot.scopes[0].enabled, true);
  // Dropping old ledger rows keeps the points.
  sqlite.exec("DELETE FROM marketplace_point_events");
  assert.equal((await pointsSnapshot(d1)).leaderboard[0].points, 500);
});

test("points export lists every wallet once, in leaderboard order", async () => {
  const { d1, sqlite } = testDatabase();
  assert.deepEqual(await pointsExport(d1), []);
  const insert = sqlite.prepare("INSERT INTO marketplace_point_wallets (wallet, points, events, first_awarded_at) VALUES (?, ?, 1, ?)");
  // Ties on points, and on points and time, so every sort key matters.
  for (let n = 1; n <= 10; n++) insert.all(wallet(n), (n % 3) * 100, `2026-01-0${(n % 2) + 1}`);

  const expected = (await pointsLeaderboard(d1, 50, 0)).map(({ rank, wallet, points }) => ({ rank, wallet, points }));
  assert.equal(expected.length, 10);
  // Page sizes that divide the row count evenly and unevenly.
  for (const size of [3, 5, 5000]) assert.deepEqual(await pointsExport(d1, size), expected);
});

test("points: two writers at once cannot award one interval twice", async () => {
  const { d1 } = testDatabase();
  const NOW = 1_800_000_000;
  const event = (n: number) => ({
    event_key: `${tx(n)}:0:sale`, scope: "other" as const, activity: "sale", wallet: wallet(1), collection: wallet(9),
    token_id: null, tx_hash: tx(n), block_number: n, timestamp: NOW - n,
  });
  const awarded = await Promise.all([ingestPoints(d1, [event(1)], NOW), ingestPoints(d1, [event(2)], NOW)]);
  assert.equal(awarded[0] + awarded[1], 1);
});
