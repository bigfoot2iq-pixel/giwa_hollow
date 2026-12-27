import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { createServiceClient } from "@/lib/db/server";
import { decodeProof } from "@/lib/launchpad/allowlist";
import { jsonError } from "@/lib/launchpad/api-auth";
import { ALLOWLIST_TABLE, isRoot } from "@/lib/launchpad/drops";
import { NO_STORE, dropDbError } from "@/lib/launchpad/drops-server";
import { checkRateLimit, rateLimitResponse } from "@/lib/utils/rateLimit";

export const dynamic = "force-dynamic";

/**
 * Whether a wallet is on the list behind `root`, and its mint proof if so.
 * Public: a proof only works for the wallet it was made for.
 */
export async function GET(request: NextRequest) {
  const limit = checkRateLimit(request, "launchpad-allowlist", { limit: 60, windowMs: 60_000 });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterSeconds);

  const root = request.nextUrl.searchParams.get("root");
  const wallet = request.nextUrl.searchParams.get("wallet");
  if (!isRoot(root) || !wallet || !isAddress(wallet, { strict: false })) {
    return jsonError("A list and a wallet address are required.", 400);
  }

  const db = await createServiceClient();
  const { data, error } = await db
    .from(ALLOWLIST_TABLE)
    .select("proof")
    .eq("root", root)
    .eq("wallet", wallet.toLowerCase())
    .maybeSingle();
  if (error) return dropDbError(error, "check the allowlist");
  return NextResponse.json({ listed: Boolean(data), proof: data ? decodeProof(data.proof) : [] }, NO_STORE);
}
