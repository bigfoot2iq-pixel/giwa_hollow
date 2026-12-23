import { NextRequest, NextResponse, after } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isMarketIndexerEnabled, triggerPublicPointsSync } from "@/lib/marketplace/points-server";
import { CACHE } from "@/lib/utils/cache";
import { checkRateLimit, rateLimitResponse } from "@/lib/utils/rateLimit";
import {
  POINT_LEADERBOARD_RPC,
  type PointLeaderboardEntry,
  type PointLeaderboardResponse,
} from "@/lib/marketplace/points";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

interface LeaderboardRow {
  rank: number | string;
  wallet: string;
  points: number | string;
  total_count: number | string;
}

/** Public combined-points leaderboard, ranked by a wallet's total points. */
export async function GET(request: NextRequest) {
  const rate = checkRateLimit(request, "points-leaderboard", {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rate.ok) return rateLimitResponse(rate.retryAfterSeconds);

  const params = request.nextUrl.searchParams;
  const parsedPage = Number.parseInt(params.get("page") ?? "1", 10);
  const parsedLimit = Number.parseInt(params.get("limit") ?? String(DEFAULT_LIMIT), 10);
  const page = Number.isFinite(parsedPage) ? Math.max(parsedPage, 1) : 1;
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const offset = (page - 1) * limit;

  try {
    const supabase = await createServiceClient();
    const { data, error } = await supabase.rpc(POINT_LEADERBOARD_RPC, {
      limit_count: limit,
      offset_count: offset,
    });

    if (error) {
      const code = (error as { code?: string }).code;
      if (code === "PGRST202" || code === "PGRST205" || code === "42883" || code === "42P01") {
        const response: PointLeaderboardResponse = {
          data: [],
          total: 0,
          page,
          limit,
          hasMore: false,
          setupRequired: true,
        };
        return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
      }
      console.error("Error fetching points leaderboard:", error);
      return NextResponse.json(
        { error: "Failed to fetch points leaderboard" },
        { status: 500 },
      );
    }

    const rows = (data ?? []) as LeaderboardRow[];
    const entries: PointLeaderboardEntry[] = rows.map((row) => ({
      rank: Number(row.rank),
      wallet: row.wallet,
      points: Number(row.points),
    }));
    const total = rows.length > 0 ? Number(rows[0].total_count) : 0;

    const response: PointLeaderboardResponse = {
      data: entries,
      total,
      page,
      limit,
      hasMore: offset + limit < total,
    };
    if (!isMarketIndexerEnabled()) after(() => triggerPublicPointsSync(supabase));
    return NextResponse.json(response, {
      headers: { "Cache-Control": CACHE.pointsLeaderboard },
    });
  } catch (error) {
    console.error("Error in points leaderboard API:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
