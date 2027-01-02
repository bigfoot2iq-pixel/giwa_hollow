import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { isMissingTableError } from "@/lib/db/errors";
import { createServiceClient } from "@/lib/db/server";
import { jsonError } from "@/lib/launchpad/api-auth";
import { NO_STORE, dropDbError } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE, unseenUpdates, type SubmissionStatus } from "@/lib/launchpad/submissions";
import { checkRateLimit, rateLimitResponse } from "@/lib/utils/rateLimit";

export const dynamic = "force-dynamic";

/**
 * What a creator has not looked at yet, for the badge in the header. Public, so
 * it works before they sign in: it gives statuses only, never names or notes.
 */
export async function GET(request: NextRequest) {
  const limit = checkRateLimit(request, "launchpad-updates", { limit: 60, windowMs: 60_000 });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterSeconds);

  const wallet = request.nextUrl.searchParams.get("wallet");
  if (!wallet || !isAddress(wallet, { strict: false })) return jsonError("A wallet address is required.", 400);

  const db = await createServiceClient();
  const { data, error } = await db.from(SUBMISSIONS_TABLE).select("status, seen_status").eq("wallet", wallet.toLowerCase());
  if (error && !isMissingTableError(error)) return dropDbError(error, "check for updates");
  return NextResponse.json({ updates: unseenUpdates((data ?? []) as { status: SubmissionStatus; seen_status: string | null }[]) }, NO_STORE);
}
