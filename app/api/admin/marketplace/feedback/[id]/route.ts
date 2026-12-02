import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSignature } from "@/lib/utils/auth";
import { getNftBucket } from "@/lib/launchpad/storage";
import {
  clean,
  FEEDBACK_PREFIX,
  FEEDBACK_STATUSES,
  isFeedbackId,
  reportKey,
  type FeedbackReport,
  type FeedbackStatus,
} from "@/lib/marketplace/feedback";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const { id } = await params;
    if (!isFeedbackId(id)) return NextResponse.json({ error: "Invalid report id" }, { status: 400, headers: NO_STORE });

    const body = (await request.json().catch(() => null)) as { status?: string; admin_note?: string | null } | null;
    const status = body?.status as FeedbackStatus | undefined;
    if (status !== undefined && !FEEDBACK_STATUSES.includes(status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400, headers: NO_STORE });
    }
    if (status === undefined && body?.admin_note === undefined) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400, headers: NO_STORE });
    }

    const bucket = await getNftBucket();
    const object = await bucket.get(reportKey(id));
    if (!object) return NextResponse.json({ error: "Report not found" }, { status: 404, headers: NO_STORE });

    const report = await object.json<FeedbackReport>();
    if (status) report.status = status;
    if (body?.admin_note !== undefined) report.adminNote = clean(body.admin_note, 1000);
    report.updatedAt = new Date().toISOString();
    await bucket.put(reportKey(id), JSON.stringify(report), {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: "no-store" },
    });
    return NextResponse.json({ report }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in PATCH /api/admin/marketplace/feedback/[id]:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

/** Delete a report and its screenshots. */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const { id } = await params;
    if (!isFeedbackId(id)) return NextResponse.json({ error: "Invalid report id" }, { status: 400, headers: NO_STORE });

    const bucket = await getNftBucket();
    const listed = await bucket.list({ prefix: `${FEEDBACK_PREFIX}${id}/`, limit: 20 });
    if (listed.objects.length) await bucket.delete(listed.objects.map((o) => o.key));
    return NextResponse.json({ success: true }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in DELETE /api/admin/marketplace/feedback/[id]:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
