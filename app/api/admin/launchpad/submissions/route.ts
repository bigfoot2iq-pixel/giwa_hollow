import { NextRequest, NextResponse } from "next/server";
import { LAUNCHPAD_REQUESTS_TABLE } from "@/lib/db/errors";
import { createServiceClient } from "@/lib/db/server";
import { jsonError, requireAdmin } from "@/lib/launchpad/api-auth";
import { grantAccessSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE, SUMMARY_COLUMNS, formFromRequest } from "@/lib/launchpad/submissions";

export const dynamic = "force-dynamic";

/** Every wallet with access and where its collection stands. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const db = await createServiceClient();
  const { data, error } = await db.from(SUBMISSIONS_TABLE).select(SUMMARY_COLUMNS).order("created_at", { ascending: false });
  if (error) return dropDbError(error, "load the submissions");
  return NextResponse.json({ submissions: data }, NO_STORE);
}

/** Let a wallet submit one collection, prefilled from its public request if it has one. */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const body = grantAccessSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);
  const { wallet, request_id } = body.data;
  const db = await createServiceClient();

  let prefill = {};
  if (request_id) {
    const { data, error } = await db.from(LAUNCHPAD_REQUESTS_TABLE).select("*").eq("id", request_id).maybeSingle();
    if (error) return dropDbError(error, "load the request");
    if (!data) return jsonError("That request no longer exists.", 404);
    prefill = { request_id, name: data.collection_name, form: formFromRequest(data) };
  } else {
    const { data, error } = await db.from(SUBMISSIONS_TABLE).select("id").eq("wallet", wallet).eq("status", "invited").limit(1);
    if (error) return dropDbError(error, "give access");
    if (data?.length) return jsonError("That wallet already has access and has not used it yet.", 409);
  }

  const { data, error } = await db.from(SUBMISSIONS_TABLE).insert({ wallet, ...prefill }).select(SUMMARY_COLUMNS).single();
  if (error?.code === "23505") return jsonError("Access was already given for this request.", 409);
  if (error) return dropDbError(error, "give access");
  if (request_id) {
    const updated = await db
      .from(LAUNCHPAD_REQUESTS_TABLE)
      .update({ status: "approved", updated_at: new Date().toISOString() })
      .eq("id", request_id);
    if (updated.error) console.error("Could not mark the request as approved:", updated.error);
  }
  return NextResponse.json({ submission: data }, { status: 201, ...NO_STORE });
}
