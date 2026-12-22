import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/utils/rateLimit";
import { MARKETPLACE_POINTS_MIGRATION } from "@/lib/marketplace/points";
import { syncMarketplacePoints } from "@/lib/marketplace/points-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

/** Force a points sync now (backfills new rules/windows and recent activity). */
export async function POST(request: NextRequest) {
  const rate = checkRateLimit(request, "admin-marketplace-points-sync", {
    limit: 12,
    windowMs: 60_000,
  });
  if (!rate.ok) return rateLimitResponse(rate.retryAfterSeconds);

  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }

    const supabase = await createServiceClient();
    try {
      const result = await syncMarketplacePoints(supabase, { force: true });
      return NextResponse.json(result, { headers: NO_STORE });
    } catch (error) {
      if (isMissingTableError(error as { code?: string; message?: string })) {
        return NextResponse.json(
          { error: `Points are not set up yet. Apply ${MARKETPLACE_POINTS_MIGRATION}, then retry.`, setupRequired: true },
          { status: 503, headers: NO_STORE },
        );
      }
      console.error("[marketplace-points] admin sync failed:", error);
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Points sync failed" },
        { status: 502, headers: NO_STORE },
      );
    }
  } catch (error) {
    console.error("Error in POST /api/admin/marketplace/points/sync:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
