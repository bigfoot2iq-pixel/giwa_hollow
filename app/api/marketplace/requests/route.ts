import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { checkRateLimit } from "@/lib/utils/rateLimit";
import {
  MARKETPLACE_REQUESTS_MIGRATION,
  MARKETPLACE_REQUESTS_TABLE,
  requestSchema,
} from "@/lib/marketplace/requests";
import { checkCollectionContract } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function unavailable() {
  console.warn(
    `[marketplace] table "${MARKETPLACE_REQUESTS_TABLE}" is missing - apply ${MARKETPLACE_REQUESTS_MIGRATION} in the Supabase SQL editor`,
  );
  return NextResponse.json(
    { error: "Listing requests are temporarily unavailable. Please try again later.", setupRequired: true },
    { status: 503, headers: NO_STORE },
  );
}

/** Submit a request to list an existing collection on the marketplace. */
export async function POST(request: NextRequest) {
  try {
    const rate = checkRateLimit(request, "marketplace-request", { limit: 3, windowMs: 10 * 60_000 });
    if (!rate.ok) {
      return NextResponse.json(
        { error: "Too many requests. Please wait a few minutes and try again." },
        { status: 429, headers: NO_STORE },
      );
    }

    const body = await request.json().catch(() => null);
    const validation = requestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: "Please check the form", details: validation.error.issues },
        { status: 400, headers: NO_STORE },
      );
    }
    const data = validation.data;

    // Honeypot tripped: pretend it worked so bots do not retry.
    if (data.company_website) {
      return NextResponse.json({ success: true, id: null }, { status: 201, headers: NO_STORE });
    }

    let check;
    try {
      check = await checkCollectionContract(data.contract_address);
    } catch (error) {
      console.error("[marketplace] contract check failed:", error);
      return NextResponse.json(
        { error: "GIWA did not answer while verifying the contract. Please try again." },
        { status: 502, headers: NO_STORE },
      );
    }
    if (!check.isErc721) {
      return NextResponse.json(
        {
          error: "That address is not an ERC-721 collection on GIWA Sepolia.",
          details: [{ path: ["contract_address"], message: "Not an ERC-721 contract on GIWA Sepolia" }],
        },
        { status: 400, headers: NO_STORE },
      );
    }
    if (check.alreadyListed) {
      return NextResponse.json(
        { error: "This collection is already on the marketplace." },
        { status: 409, headers: NO_STORE },
      );
    }

    const supabase = await createServiceClient();
    const { data: inserted, error, status } = await supabase
      .from(MARKETPLACE_REQUESTS_TABLE)
      .insert({
        contract_address: data.contract_address.toLowerCase(),
        collection_name: data.collection_name,
        slug: data.slug,
        description: data.description,
        logo_url: data.logo_url,
        banner_url: data.banner_url,
        website_url: data.website_url,
        x_url: data.x_url,
        discord_url: data.discord_url,
        telegram_url: data.telegram_url,
        royalty_bps: data.royalty_bps,
        royalty_receiver: data.royalty_receiver?.toLowerCase() ?? null,
        creator_wallet: data.creator_wallet?.toLowerCase() ?? null,
        contact_email: data.contact_email,
        contact_x: data.contact_x,
        notes: data.notes,
        onchain_name: check.name,
        onchain_symbol: check.symbol,
        onchain_supply: check.totalSupply,
        status: "pending",
      })
      .select("id")
      .single();

    if (error) {
      if (isMissingTableError(error, status)) return unavailable();
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "A request for this contract is already being reviewed." },
          { status: 409, headers: NO_STORE },
        );
      }
      console.error("[marketplace] could not save request:", error);
      return NextResponse.json(
        { error: "Could not save the request. Please try again." },
        { status: 500, headers: NO_STORE },
      );
    }

    return NextResponse.json({ success: true, id: inserted.id }, { status: 201, headers: NO_STORE });
  } catch (error) {
    console.error("Error in POST /api/marketplace/requests:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

/** A creator's own requests (status only, no contact details). */
export async function GET(request: NextRequest) {
  const wallet = request.nextUrl.searchParams.get("wallet")?.trim();
  if (!wallet || !isAddress(wallet)) {
    return NextResponse.json({ error: "A valid wallet is required." }, { status: 400, headers: NO_STORE });
  }
  const rate = checkRateLimit(request, "marketplace-request-status", { limit: 30, windowMs: 60_000 });
  if (!rate.ok) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: NO_STORE });
  }

  try {
    const supabase = await createServiceClient();
    const { data, error, status } = await supabase
      .from(MARKETPLACE_REQUESTS_TABLE)
      .select("id, contract_address, collection_name, status, admin_notes, created_at, updated_at")
      .eq("creator_wallet", wallet.toLowerCase())
      .order("created_at", { ascending: false })
      .limit(20);

    if (error) {
      if (isMissingTableError(error, status)) {
        return NextResponse.json({ requests: [], setupRequired: true }, { headers: NO_STORE });
      }
      console.error("[marketplace] could not read requests:", error);
      return NextResponse.json({ error: "Could not load your requests." }, { status: 500, headers: NO_STORE });
    }

    // Admin notes are only shown back for rejected requests (the reason).
    const requests = (data ?? []).map((row) => ({
      ...row,
      admin_notes: row.status === "rejected" ? row.admin_notes : null,
    }));
    return NextResponse.json({ requests }, { headers: { "Cache-Control": "private, max-age=15" } });
  } catch (error) {
    console.error("Error in GET /api/marketplace/requests:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
