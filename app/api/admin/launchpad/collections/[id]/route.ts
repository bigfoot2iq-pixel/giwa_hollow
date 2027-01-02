import { NextRequest, NextResponse } from "next/server";
import { LAUNCHPAD_REQUESTS_TABLE } from "@/lib/db/errors";
import { createServiceClient } from "@/lib/db/server";
import { jsonError, requireAdmin } from "@/lib/launchpad/api-auth";
import { DROPS_TABLE } from "@/lib/launchpad/drops";
import { updateDropSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE } from "@/lib/launchpad/submissions";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Context) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const body = updateDropSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);

  const { id } = await params;
  const db = await createServiceClient();
  const { data, error } = await db
    .from(DROPS_TABLE)
    .update({ ...body.data, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) return dropDbError(error, "save the collection");
  if (!data) return jsonError("That collection no longer exists.", 404);
  if (body.data.contract_address) await markLaunched(db, id);
  return NextResponse.json({ collection: data }, NO_STORE);
}

/** Tell the creator, if one submitted this. The collection is live either way. */
async function markLaunched(db: Awaited<ReturnType<typeof createServiceClient>>, collectionId: string) {
  const updated_at = new Date().toISOString();
  const { data, error } = await db
    .from(SUBMISSIONS_TABLE)
    .update({ status: "launched", updated_at })
    .eq("collection_id", collectionId)
    .select("request_id");
  if (error) return console.error("Could not mark the submission as launched:", error);
  const requestId = data?.[0]?.request_id;
  if (requestId) await db.from(LAUNCHPAD_REQUESTS_TABLE).update({ status: "launched", updated_at }).eq("id", requestId);
}

/** Drafts only: a deployed collection can be hidden, but its page is not lost. */
export async function DELETE(request: NextRequest, { params }: Context) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const { id } = await params;
  const db = await createServiceClient();
  const { data, error } = await db.from(DROPS_TABLE).delete().eq("id", id).is("contract_address", null).select("id");
  if (error) return dropDbError(error, "delete the draft");
  if (!data?.length) return jsonError("Only drafts can be deleted. Hide the collection instead.", 409);
  return NextResponse.json({ ok: true }, NO_STORE);
}
