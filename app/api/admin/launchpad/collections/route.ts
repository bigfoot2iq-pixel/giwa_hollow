import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { jsonError, requireAdmin } from "@/lib/launchpad/api-auth";
import { DROPS_TABLE } from "@/lib/launchpad/drops";
import { newCollectionSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE } from "@/lib/launchpad/submissions";

export const dynamic = "force-dynamic";

/** Every collection, drafts and hidden ones included. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const db = await createServiceClient();
  const { data, error } = await db.from(DROPS_TABLE).select("*").order("created_at", { ascending: false });
  if (error) return dropDbError(error, "load the collections");
  return NextResponse.json({ collections: data }, NO_STORE);
}

/**
 * Save a draft. It goes public once its contract address is set. One made from
 * a creator's submission stays linked to it, and opens on its own schedule.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const body = newCollectionSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);

  const { submission_id, ...row } = body.data;
  const db = await createServiceClient();
  const { data, error } = await db
    .from(DROPS_TABLE)
    .insert(submission_id ? { ...row, auto_open: true } : row)
    .select("*")
    .single();
  if (error) return dropDbError(error, "save the collection");

  if (submission_id) {
    const linked = await db
      .from(SUBMISSIONS_TABLE)
      .update({ collection_id: data.id, updated_at: new Date().toISOString() })
      .eq("id", submission_id)
      .eq("status", "submitted")
      .is("collection_id", null)
      .select("id");
    if (linked.error || !linked.data?.length) {
      await db.from(DROPS_TABLE).delete().eq("id", data.id);
      return linked.error
        ? dropDbError(linked.error, "save the collection")
        : jsonError("This submission changed in the meantime. Reload the page.", 409);
    }
  }
  return NextResponse.json({ collection: data }, { status: 201, ...NO_STORE });
}
