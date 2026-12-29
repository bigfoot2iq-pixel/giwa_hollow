import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { jsonError, requireAdmin } from "@/lib/launchpad/api-auth";
import { DROPS_TABLE } from "@/lib/launchpad/drops";
import { updateDropSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";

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
  return NextResponse.json({ collection: data }, NO_STORE);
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
