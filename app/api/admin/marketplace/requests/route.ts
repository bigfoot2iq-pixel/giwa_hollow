import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import {
  MARKETPLACE_REQUESTS_MIGRATION,
  MARKETPLACE_REQUESTS_TABLE,
  REQUEST_STATUSES,
} from "@/lib/marketplace/requests";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }

    const status = request.nextUrl.searchParams.get("status");
    const supabase = await createServiceClient();
    let query = supabase
      .from(MARKETPLACE_REQUESTS_TABLE)
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (status && (REQUEST_STATUSES as readonly string[]).includes(status)) {
      query = query.eq("status", status);
    }

    const { data, error, status: responseStatus } = await query;
    if (error) {
      // Keep the admin tab usable before the migration is applied and point
      // at the file to run instead of failing every load.
      if (isMissingTableError(error, responseStatus)) {
        return NextResponse.json(
          { requests: [], setupRequired: true, migration: MARKETPLACE_REQUESTS_MIGRATION },
          { headers: NO_STORE },
        );
      }
      console.error("[marketplace] admin list failed:", error);
      return NextResponse.json({ error: "Failed to load listing requests" }, { status: 500, headers: NO_STORE });
    }

    return NextResponse.json({ requests: data ?? [] }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in GET /api/admin/marketplace/requests:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
