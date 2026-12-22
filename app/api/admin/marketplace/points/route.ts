import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import {
  MARKETPLACE_POINTS_MIGRATION,
  POINT_BALANCES_VIEW,
  sumWalletPoints,
} from "@/lib/marketplace/points";
import {
  loadPointsConfig,
  loadRecentPointEvents,
  type PointsConfig,
} from "@/lib/marketplace/points-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const setupPayload = {
  setupRequired: true,
  migration: MARKETPLACE_POINTS_MIGRATION,
  scopes: [],
  rules: [],
  sync: { lastSyncedAt: null, lastError: null },
  events: [],
  eventsHasMore: false,
  totals: { ariwa: 0, other: 0, total: 0 },
};

const DEFAULT_EVENTS_LIMIT = 10;
const MAX_EVENTS_LIMIT = 50;

/** Admin view: windows, rules, sync state, recent ledger and global totals. */
export async function GET(request: NextRequest) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }

    const supabase = await createServiceClient();
    let config: PointsConfig;
    try {
      config = await loadPointsConfig(supabase);
    } catch (error) {
      if (isMissingTableError(error as { code?: string; message?: string })) {
        return NextResponse.json(setupPayload, { headers: NO_STORE });
      }
      throw error;
    }

    const offsetParam = Number(request.nextUrl.searchParams.get("offset") ?? "0");
    const limitParam = Number(request.nextUrl.searchParams.get("limit") ?? String(DEFAULT_EVENTS_LIMIT));
    const offset = Number.isInteger(offsetParam) && offsetParam > 0 ? offsetParam : 0;
    const limit =
      Number.isInteger(limitParam) && limitParam > 0
        ? Math.min(limitParam, MAX_EVENTS_LIMIT)
        : DEFAULT_EVENTS_LIMIT;

    const [recent, balanceResult] = await Promise.all([
      loadRecentPointEvents(supabase, limit, offset).catch(() => ({ events: [], hasMore: false })),
      supabase.from(POINT_BALANCES_VIEW).select("scope, points").limit(10_000),
    ]);

    let totals = { ariwa: 0, other: 0, total: 0 };
    if (balanceResult.data) {
      totals = sumWalletPoints(
        balanceResult.data as Array<{ scope: string; points: number | string }>,
      );
    }

    return NextResponse.json(
      {
        ...config,
        events: recent.events,
        eventsHasMore: recent.hasMore,
        totals,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error("Error in GET /api/admin/marketplace/points:", error);
    return NextResponse.json({ error: "Failed to load points configuration" }, { status: 500, headers: NO_STORE });
  }
}
