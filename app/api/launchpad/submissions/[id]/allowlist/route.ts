import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, type Address } from "viem";
import { giwaSepolia } from "@/lib/contracts/config";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { createServiceClient } from "@/lib/db/server";
import { MAX_ALLOWLIST_WALLETS } from "@/lib/launchpad/allowlist";
import { jsonError } from "@/lib/launchpad/api-auth";
import { requireCreator } from "@/lib/launchpad/creator-auth";
import { ALLOWLIST_TABLE, DROPS_TABLE, isRoot } from "@/lib/launchpad/drops";
import { allowlistUploadSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE } from "@/lib/launchpad/submissions";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** The signed-in creator's launched collection. */
async function ownCollection(request: NextRequest, { params }: Context) {
  const auth = await requireCreator(request);
  if ("response" in auth) return auth;

  const { id } = await params;
  const db = await createServiceClient();
  const { data, error } = await db
    .from(SUBMISSIONS_TABLE)
    .select("id, collection_id, upload_roots")
    .eq("id", id)
    .eq("wallet", auth.wallet)
    .eq("status", "launched")
    .maybeSingle();
  if (error) return { response: dropDbError(error, "load your collection") };
  if (!data) return { response: jsonError("That is not one of your launched collections.", 404) };
  return { db, submission: data as { id: string; collection_id: string | null; upload_roots: string[] } };
}

/** The wallets on a list the creator's own contract uses, to edit it. */
export async function GET(request: NextRequest, context: Context) {
  const own = await ownCollection(request, context);
  if ("response" in own) return own.response;
  const { db, submission } = own;

  const root = request.nextUrl.searchParams.get("root");
  if (!isRoot(root)) return jsonError("A list root is required.", 400);

  const drop = await db.from(DROPS_TABLE).select("contract_address").eq("id", submission.collection_id).maybeSingle();
  if (drop.error) return dropDbError(drop.error, "load your collection");
  if (!drop.data?.contract_address) return jsonError("That collection no longer exists.", 404);
  try {
    const client = createPublicClient({
      chain: giwaSepolia,
      transport: http(process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL),
    });
    const info = await client.readContract({
      address: drop.data.contract_address as Address,
      abi: LaunchpadCollectionABI,
      functionName: "launchInfo",
    });
    if (!info.phases.some((phase) => phase.merkleRoot === root)) {
      return jsonError("Your collection does not use that wallet list.", 403);
    }
  } catch (error) {
    console.error("Could not read the collection's lists:", error);
    return jsonError("GIWA did not answer. Please try again.", 502);
  }

  const { data, error } = await db
    .from(ALLOWLIST_TABLE)
    .select("wallet")
    .eq("root", root)
    .order("wallet")
    .limit(MAX_ALLOWLIST_WALLETS);
  if (error) return dropDbError(error, "load the wallet list");
  return NextResponse.json({ wallets: (data ?? []).map((row) => row.wallet) }, NO_STORE);
}

/** One chunk of a new list. Safe to repeat. */
export async function POST(request: NextRequest, context: Context) {
  const own = await ownCollection(request, context);
  if ("response" in own) return own.response;
  const { db, submission } = own;

  const body = allowlistUploadSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);
  const { root, entries } = body.data;

  if (!submission.upload_roots.includes(root)) {
    const existing = await db.from(ALLOWLIST_TABLE).select("wallet").eq("root", root).limit(1);
    if (existing.error) return dropDbError(existing.error, "save the wallet list");
    // The same wallets always give the same root, so a list that is already
    // there needs nothing, and nobody can add to another collection's list.
    if (existing.data?.length) return NextResponse.json({ saved: entries.length }, NO_STORE);
    const claimed = await db
      .from(SUBMISSIONS_TABLE)
      .update({ upload_roots: [...submission.upload_roots, root] })
      .eq("id", submission.id);
    if (claimed.error) return dropDbError(claimed.error, "save the wallet list");
  }

  const { error } = await db
    .from(ALLOWLIST_TABLE)
    .upsert(entries.map((entry) => ({ root, ...entry })), { onConflict: "root,wallet", ignoreDuplicates: true });
  if (error) return dropDbError(error, "save the wallet list");
  return NextResponse.json({ saved: entries.length }, NO_STORE);
}
