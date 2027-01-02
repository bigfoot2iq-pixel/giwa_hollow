import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { jsonError, requireAdmin } from "@/lib/launchpad/api-auth";
import { sendBackSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE, SUMMARY_COLUMNS } from "@/lib/launchpad/submissions";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** One submission with its whole form. */
export async function GET(request: NextRequest, { params }: Context) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const { id } = await params;
  const db = await createServiceClient();
  const { data, error } = await db.from(SUBMISSIONS_TABLE).select("*").eq("id", id).maybeSingle();
  if (error) return dropDbError(error, "load the submission");
  if (!data) return jsonError("That submission no longer exists.", 404);
  return NextResponse.json({ submission: data }, NO_STORE);
}

/** Send it back to the creator with a note. */
export async function PATCH(request: NextRequest, { params }: Context) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const body = sendBackSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);

  const { id } = await params;
  const db = await createServiceClient();
  const { data, error } = await db
    .from(SUBMISSIONS_TABLE)
    .update({ ...body.data, status: "changes", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "submitted")
    .is("collection_id", null)
    .select(SUMMARY_COLUMNS)
    .maybeSingle();
  if (error) return dropDbError(error, "send the submission back");
  if (!data) return jsonError("Only a submission that is waiting for review, without a draft, can be sent back.", 409);
  return NextResponse.json({ submission: data }, NO_STORE);
}

/** Take access away. Launched collections and ones being deployed keep their record. */
export async function DELETE(request: NextRequest, { params }: Context) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const { id } = await params;
  const db = await createServiceClient();
  const { data, error } = await db
    .from(SUBMISSIONS_TABLE)
    .delete()
    .eq("id", id)
    .neq("status", "launched")
    .is("collection_id", null)
    .select("id");
  if (error) return dropDbError(error, "remove access");
  if (!data?.length) return jsonError("This one already has a collection. Delete its draft first.", 409);
  return NextResponse.json({ ok: true }, NO_STORE);
}
