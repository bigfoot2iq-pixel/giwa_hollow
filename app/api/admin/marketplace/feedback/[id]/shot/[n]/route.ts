import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSignature } from "@/lib/utils/auth";
import { getNftBucket } from "@/lib/launchpad/storage";
import { isFeedbackId, MAX_SHOTS, shotKey, SHOT_EXTENSIONS } from "@/lib/marketplace/feedback";

export const dynamic = "force-dynamic";

/** Stream one screenshot to an authenticated admin (the bucket stays private). */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; n: string }> },
) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id, n } = await params;
    const index = Number(n);
    if (!isFeedbackId(id) || !Number.isInteger(index) || index < 1 || index > MAX_SHOTS) {
      return NextResponse.json({ error: "Invalid screenshot" }, { status: 400 });
    }

    const ext = request.nextUrl.searchParams.get("ext") ?? "";
    if (!(ext in SHOT_EXTENSIONS)) return NextResponse.json({ error: "Invalid screenshot" }, { status: 400 });

    const bucket = await getNftBucket();
    const object = await bucket.get(shotKey(id, index, ext));
    if (!object) return NextResponse.json({ error: "Not found" }, { status: 404 });

    return new NextResponse(object.body, {
      headers: {
        "Content-Type": SHOT_EXTENSIONS[ext],
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Error in GET admin feedback shot:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
