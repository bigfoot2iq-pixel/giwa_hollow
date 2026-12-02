import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSignature } from "@/lib/utils/auth";
import { getNftBucket } from "@/lib/launchpad/storage";
import { FEEDBACK_PREFIX, reportKey, type FeedbackReport } from "@/lib/marketplace/feedback";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
// Each report is one R2 read; Workers cap subrequests per invocation, so page.
const PAGE_SIZE = 25;

/** Newest-first page of feedback reports. */
export async function GET(request: NextRequest) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const cursor = request.nextUrl.searchParams.get("cursor") || undefined;
    const bucket = await getNftBucket();
    const page = await bucket.list({ prefix: FEEDBACK_PREFIX, delimiter: "/", limit: PAGE_SIZE, cursor });

    const reports = (
      await Promise.all(
        page.delimitedPrefixes.map(async (prefix) => {
          const id = prefix.slice(FEEDBACK_PREFIX.length).replace(/\/$/, "");
          try {
            const object = await bucket.get(reportKey(id));
            return object ? await object.json<FeedbackReport>() : null;
          } catch {
            return null;
          }
        }),
      )
    ).filter((r): r is FeedbackReport => !!r);

    return NextResponse.json({ reports, cursor: page.truncated ? page.cursor ?? null : null }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in GET /api/admin/marketplace/feedback:", error);
    return NextResponse.json({ error: "Failed to load feedback" }, { status: 500, headers: NO_STORE });
  }
}
