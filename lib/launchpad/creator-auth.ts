import { createPublicClient, http, isAddress, verifyMessage, type Address, type Hex } from "viem";
import { NextRequest, NextResponse } from "next/server";
import { giwaSepolia } from "@/lib/contracts/config";
import { checkRateLimit, rateLimitResponse } from "@/lib/utils/rateLimit";
import { jsonError } from "./api-auth";
import { CREATOR_SESSION_MS, creatorSignInMessage } from "./submissions";

const CLOCK_SKEW_MS = 60_000;

/** The wallet that signed in, from the headers useSignedAuth sends. */
export async function requireCreator(request: NextRequest): Promise<{ wallet: string } | { response: Response | NextResponse }> {
  // Room for a long wallet list, which is uploaded in chunks.
  const rate = checkRateLimit(request, "launchpad-creator", { limit: 120, windowMs: 60_000 });
  if (!rate.ok) return { response: rateLimitResponse(rate.retryAfterSeconds) };

  const denied = { response: jsonError("Your sign-in expired. Sign in again.", 401) };
  const wallet = request.headers.get("x-creator-wallet") ?? "";
  const signature = request.headers.get("x-creator-signature") ?? "";
  const timestamp = request.headers.get("x-creator-timestamp") ?? "";
  const age = Date.now() - Number(timestamp);
  if (!isAddress(wallet, { strict: false }) || !/^0x[0-9a-fA-F]+$/.test(signature) || !/^\d+$/.test(timestamp)) return denied;
  if (age > CREATOR_SESSION_MS || age < -CLOCK_SKEW_MS) return denied;

  const signed = {
    address: wallet.toLowerCase() as Address,
    message: creatorSignInMessage(wallet, timestamp),
    signature: signature as Hex,
  };
  // Ordinary wallets are checked here; contract wallets need the chain (EIP-1271).
  const valid =
    (await verifyMessage(signed).catch(() => false)) ||
    (await createPublicClient({
      chain: giwaSepolia,
      transport: http(process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL),
    })
      .verifyMessage(signed)
      .catch(() => false));
  return valid ? { wallet: signed.address } : denied;
}
