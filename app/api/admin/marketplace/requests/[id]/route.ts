import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import {
  adminUpdateSchema,
  MARKETPLACE_REQUESTS_MIGRATION,
  MARKETPLACE_REQUESTS_TABLE,
} from "@/lib/marketplace/requests";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const { id } = await params;
    if (!UUID.test(id)) {
      return NextResponse.json({ error: "Invalid request id" }, { status: 400, headers: NO_STORE });
    }

    const validation = adminUpdateSchema.safeParse(await request.json().catch(() => null));
    if (!validation.success) {
      return NextResponse.json(
        { error: "Invalid request body", details: validation.error.issues },
        { status: 400, headers: NO_STORE },
      );
    }
    const update = validation.data;
    if (update.status === undefined && update.admin_notes === undefined && update.launch_tx === undefined) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400, headers: NO_STORE });
    }

    const supabase = await createServiceClient();
    const { data, error, status } = await supabase
      .from(MARKETPLACE_REQUESTS_TABLE)
      .update({ ...update, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();

    if (error) {
      if (isMissingTableError(error, status)) {
        return NextResponse.json(
          { error: `Listing requests are not set up yet. Apply ${MARKETPLACE_REQUESTS_MIGRATION}, then retry.`, setupRequired: true },
          { status: 503, headers: NO_STORE },
        );
      }
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "Another open request already exists for this contract." },
          { status: 409, headers: NO_STORE },
        );
      }
      if (error.code === "PGRST116") {
        return NextResponse.json({ error: "Request not found" }, { status: 404, headers: NO_STORE });
      }
      console.error("[marketplace] admin update failed:", error);
      return NextResponse.json({ error: "Failed to update the request" }, { status: 500, headers: NO_STORE });
    }

    return NextResponse.json({ request: data }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in PATCH /api/admin/marketplace/requests/[id]:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
