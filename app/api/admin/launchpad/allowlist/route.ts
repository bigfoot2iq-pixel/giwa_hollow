import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { MAX_ALLOWLIST_WALLETS } from "@/lib/launchpad/allowlist";
import { jsonError, requireAdmin } from "@/lib/launchpad/api-auth";
import { ALLOWLIST_TABLE, isRoot } from "@/lib/launchpad/drops";
import { allowlistUploadSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";

export const dynamic = "force-dynamic";

/** The wallets behind a root, to edit a saved list. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const root = request.nextUrl.searchParams.get("root");
  if (!isRoot(root)) return jsonError("A list root is required.", 400);

  const db = await createServiceClient();
  const { data, error } = await db
    .from(ALLOWLIST_TABLE)
    .select("wallet")
    .eq("root", root)
    .order("wallet")
    .limit(MAX_ALLOWLIST_WALLETS);
  if (error) return dropDbError(error, "load the wallet list");
  return NextResponse.json({ wallets: (data ?? []).map((row) => row.wallet) }, NO_STORE);
}

/** One chunk of a list. Safe to repeat: rows that already exist are kept. */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const body = allowlistUploadSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);

  const { root, entries } = body.data;
  const db = await createServiceClient();
  const { error } = await db
    .from(ALLOWLIST_TABLE)
    .upsert(entries.map((entry) => ({ root, ...entry })), { onConflict: "root,wallet", ignoreDuplicates: true });
  if (error) return dropDbError(error, "save the wallet list");
  return NextResponse.json({ saved: entries.length }, NO_STORE);
}
