import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { requireCreator } from "@/lib/launchpad/creator-auth";
import { DROPS_TABLE } from "@/lib/launchpad/drops";
import { NO_STORE, dropDbError } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE, type Submission } from "@/lib/launchpad/submissions";

export const dynamic = "force-dynamic";

/** The signed-in wallet's own submissions. None means it has no access. */
export async function GET(request: NextRequest) {
  const auth = await requireCreator(request);
  if ("response" in auth) return auth.response;

  const db = await createServiceClient();
  const { data, error } = await db
    .from(SUBMISSIONS_TABLE)
    .select("*")
    .eq("wallet", auth.wallet)
    .order("created_at", { ascending: false });
  if (error) return dropDbError(error, "load your collections");

  const submissions = (data ?? []) as Submission[];
  // Opening this page is what clears the badge in the header. Matching the
  // status keeps a change made in the meantime unseen.
  const statuses = new Set((data ?? []).flatMap((row) => (row.status === row.seen_status ? [] : [row.status])));
  for (const status of statuses) {
    const ids = submissions.filter((entry) => entry.status === status).map((entry) => entry.id);
    const seen = await db.from(SUBMISSIONS_TABLE).update({ seen_status: status }).in("id", ids).eq("status", status);
    if (seen.error) console.error("Could not mark the collections as seen:", seen.error);
  }

  const launched = submissions.flatMap((entry) => (entry.status === "launched" && entry.collection_id ? [entry.collection_id] : []));
  const pages = new Map<string, { slug: string; contract_address: string }>();
  if (launched.length) {
    const drops = await db.from(DROPS_TABLE).select("id, slug, contract_address").in("id", launched);
    for (const drop of drops.data ?? []) pages.set(drop.id, { slug: drop.slug, contract_address: drop.contract_address });
  }
  return NextResponse.json(
    { submissions: submissions.map((entry) => ({ ...entry, page: pages.get(entry.collection_id ?? "") ?? null })) },
    NO_STORE,
  );
}
