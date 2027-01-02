import { NextRequest, NextResponse } from "next/server";
import { zeroAddress } from "viem";
import { contracts } from "@/lib/contracts/config";
import { createServiceClient } from "@/lib/db/server";
import { jsonError } from "@/lib/launchpad/api-auth";
import { requireCreator } from "@/lib/launchpad/creator-auth";
import { DROPS_TABLE } from "@/lib/launchpad/drops";
import { submissionFormSchema } from "@/lib/launchpad/drops-schema";
import { NO_STORE, dropDbError, invalidBody } from "@/lib/launchpad/drops-server";
import { SUBMISSIONS_TABLE, liveTime, liveTimeError } from "@/lib/launchpad/submissions";

export const dynamic = "force-dynamic";

/** Send the filled-in form for review. It is locked until the admin sends it back. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCreator(request);
  if ("response" in auth) return auth.response;

  const body = submissionFormSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return invalidBody(body.error);
  const form = body.data;
  if (![zeroAddress, contracts.ariwaToken.address?.toLowerCase()].includes(form.payment.toLowerCase() as `0x${string}`)) {
    return jsonError("Pick a payment currency.", 400);
  }
  // Checked here with the server's clock: the review time is not the browser's call.
  const now = Date.now();
  const timeError = liveTimeError(form.schedule, Math.floor(now / 1000));
  if (timeError) return jsonError(timeError, 400);

  const db = await createServiceClient();
  const taken = await db.from(DROPS_TABLE).select("id").eq("slug", form.details.slug).maybeSingle();
  if (taken.error) return dropDbError(taken.error, "send your collection");
  if (taken.data) return jsonError("Another collection already uses that page link.", 409);

  const { id } = await params;
  const live = liveTime(form.schedule);
  const { data, error } = await db
    .from(SUBMISSIONS_TABLE)
    .update({
      form,
      name: form.details.name,
      live_at: live === null ? null : new Date(live * 1000).toISOString(),
      status: "submitted",
      // So that being sent back a second time counts as news again.
      seen_status: "submitted",
      submitted_at: new Date(now).toISOString(),
      admin_note: null,
      updated_at: new Date(now).toISOString(),
    })
    .eq("id", id)
    .eq("wallet", auth.wallet)
    .in("status", ["invited", "changes"])
    .select("*")
    .maybeSingle();
  if (error) return dropDbError(error, "send your collection");
  if (!data) return jsonError("This collection was already sent, or your access was removed. Reload the page.", 409);
  return NextResponse.json({ submission: { ...data, page: null } }, NO_STORE);
}
