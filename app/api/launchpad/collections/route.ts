import { NextResponse } from "next/server";
import { isMissingTableError } from "@/lib/db/errors";
import { createServiceClient } from "@/lib/db/server";
import { DROPS_TABLE } from "@/lib/launchpad/drops";
import { dropDbError } from "@/lib/launchpad/drops-server";
import { CACHE } from "@/lib/utils/cache";

export const dynamic = "force-dynamic";

/** Every published collection. The index and each collection page read this. */
export async function GET() {
  const db = await createServiceClient();
  const { data, error } = await db
    .from(DROPS_TABLE)
    .select("*")
    .eq("published", true)
    .not("contract_address", "is", null)
    .order("created_at", { ascending: false });

  // Before the migration runs there is simply nothing to show.
  if (error && !isMissingTableError(error)) return dropDbError(error, "load the collections");
  return NextResponse.json({ collections: data ?? [] }, { headers: { "Cache-Control": CACHE.launchpadCollections } });
}
