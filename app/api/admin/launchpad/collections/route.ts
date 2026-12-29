import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { requireAdmin } from "@/lib/launchpad/api-auth";
import { DROPS_TABLE } from "@/lib/launchpad/drops";
import { createDropSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";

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

/** Save a draft. It goes public once its contract address is set. */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ("response" in auth) return auth.response;

  const body = createDropSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);

  const db = await createServiceClient();
  const { data, error } = await db.from(DROPS_TABLE).insert(body.data).select("*").single();
  if (error) return dropDbError(error, "save the collection");
  return NextResponse.json({ collection: data }, { status: 201, ...NO_STORE });
}
