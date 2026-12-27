import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { isMissingTableError } from "@/lib/db/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import { POINT_EXPORT_RPC, type PointLeaderboardEntry } from "@/lib/marketplace/points";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** The whole points leaderboard as CSV: every wallet and its total points. */
export async function GET(request: NextRequest) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }

    const db = await createServiceClient();
    const { data, error } = await db.rpc(POINT_EXPORT_RPC);
    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json({ error: "Points are not set up yet" }, { status: 503, headers: NO_STORE });
      }
      throw error;
    }

    // Ranks and points are numbers and wallets are 0x addresses: nothing to escape.
    const lines = ((data ?? []) as PointLeaderboardEntry[]).map((row) => `${row.rank},${row.wallet},${row.points}`);
    return new NextResponse(["rank,wallet,total_points", ...lines, ""].join("\r\n"), {
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="ariwa-points.csv"',
      },
    });
  } catch (error) {
    console.error("Error in GET /api/admin/marketplace/points/export:", error);
    return NextResponse.json({ error: "Failed to export points" }, { status: 500, headers: NO_STORE });
  }
}
