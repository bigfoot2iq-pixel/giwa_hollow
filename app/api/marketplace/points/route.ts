import { NextRequest, NextResponse, after } from "next/server";
import { isAddress } from "viem";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/utils/rateLimit";
import {
  MARKETPLACE_POINTS_MIGRATION,
  emptyWalletPoints,
  type PointsApiResponse,
} from "@/lib/marketplace/points";
import {
  isMarketIndexerEnabled,
  loadPointsConfig,
  loadWalletPoints,
  triggerPublicPointsSync,
  type PointsConfig,
} from "@/lib/marketplace/points-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const setupResponse = (wallet: PointsApiResponse["wallet"]): PointsApiResponse => ({
  setupRequired: true,
  migration: MARKETPLACE_POINTS_MIGRATION,
  scopes: [],
  rules: [],
  wallet,
  events: [],
});

const missingSetup = (error: unknown) =>
  isMissingTableError(error as { code?: string; message?: string });

/**
 * Public points configuration plus (when a wallet is provided) that wallet's
 * combined points balance and recent awards. Configuration is always included
 * so the points guide and activity reward hints can show live rules.
 *
 * When a wallet is requested, the balance answers from the stored ledger
 * immediately; on-chain sync runs after the response so page loads never wait
 * on log scans.
 */
export async function GET(request: NextRequest) {
  const rate = checkRateLimit(request, "marketplace-points", { limit: 120, windowMs: 60_000 });
  if (!rate.ok) return rateLimitResponse(rate.retryAfterSeconds);

  try {
    const walletParam = request.nextUrl.searchParams.get("wallet");
    if (walletParam && !isAddress(walletParam, { strict: false })) {
      return NextResponse.json({ error: "Invalid wallet address" }, { status: 400, headers: NO_STORE });
    }
    const wallet = walletParam?.toLowerCase() ?? null;

    const supabase = await createServiceClient();
    let config: PointsConfig;
    try {
      config = await loadPointsConfig(supabase);
    } catch (error) {
      if (missingSetup(error)) {
        return NextResponse.json(setupResponse(wallet ? emptyWalletPoints() : null), {
          headers: NO_STORE,
        });
      }
      throw error;
    }

    let walletResult: Awaited<ReturnType<typeof loadWalletPoints>> = { wallet: null, events: [] };
    if (wallet) {
      try {
        walletResult = await loadWalletPoints(supabase, wallet);
      } catch (error) {
        if (missingSetup(error)) {
          return NextResponse.json(setupResponse(emptyWalletPoints()), { headers: NO_STORE });
        }
        throw error;
      }

      const syncParam = request.nextUrl.searchParams.get("sync");
      if (syncParam !== "0") {
        // Never block the response on chain scanning: claim the throttled slot
        // after the response is sent.
        if (!isMarketIndexerEnabled()) after(() => triggerPublicPointsSync(supabase));
      }
    }

    const response: PointsApiResponse = {
      scopes: config.scopes,
      rules: config.rules,
      wallet: walletResult.wallet,
      events: walletResult.events,
    };
    return NextResponse.json(response, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in GET /api/marketplace/points:", error);
    return NextResponse.json({ error: "Failed to load points" }, { status: 500, headers: NO_STORE });
  }
}
