import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import {
  MARKETPLACE_POINTS_MIGRATION,
  POINT_RULES_TABLE,
  ruleUpdateSchema,
} from "@/lib/marketplace/points";
import { ruleFromRow } from "@/lib/marketplace/points-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RuleRow {
  id: string;
  scope: string;
  activity: string;
  points: number;
  enabled: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const { id } = await params;
    if (!UUID.test(id)) {
      return NextResponse.json({ error: "Invalid rule id" }, { status: 400, headers: NO_STORE });
    }

    const validation = ruleUpdateSchema.safeParse(await request.json().catch(() => null));
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.issues[0]?.message ?? "Invalid rule update", details: validation.error.issues },
        { status: 400, headers: NO_STORE },
      );
    }

    const supabase = await createServiceClient();
    const { data, error, status } = await supabase
      .from(POINT_RULES_TABLE)
      .update({ ...validation.data, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("id, scope, activity, points, enabled, created_at, updated_at")
      .single();

    if (error) {
      if (isMissingTableError(error, status)) {
        return NextResponse.json(
          { error: `Points are not set up yet. Apply ${MARKETPLACE_POINTS_MIGRATION}, then retry.`, setupRequired: true },
          { status: 503, headers: NO_STORE },
        );
      }
      if (error.code === "PGRST116") {
        return NextResponse.json({ error: "Rule not found" }, { status: 404, headers: NO_STORE });
      }
      console.error("[marketplace-points] rule update failed:", error);
      return NextResponse.json({ error: "Failed to update the points rule" }, { status: 500, headers: NO_STORE });
    }

    return NextResponse.json({ rule: ruleFromRow(data as RuleRow) }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in PATCH /api/admin/marketplace/points/rules/[id]:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const { id } = await params;
    if (!UUID.test(id)) {
      return NextResponse.json({ error: "Invalid rule id" }, { status: 400, headers: NO_STORE });
    }

    const supabase = await createServiceClient();
    const { data, error, status } = await supabase
      .from(POINT_RULES_TABLE)
      .delete()
      .eq("id", id)
      .select("id");

    if (error) {
      if (isMissingTableError(error, status)) {
        return NextResponse.json(
          { error: `Points are not set up yet. Apply ${MARKETPLACE_POINTS_MIGRATION}, then retry.`, setupRequired: true },
          { status: 503, headers: NO_STORE },
        );
      }
      console.error("[marketplace-points] rule delete failed:", error);
      return NextResponse.json({ error: "Failed to delete the points rule" }, { status: 500, headers: NO_STORE });
    }
    if (!data || data.length === 0) {
      return NextResponse.json({ error: "Rule not found" }, { status: 404, headers: NO_STORE });
    }

    return NextResponse.json({ deleted: true }, { headers: NO_STORE });
  } catch (error) {
    console.error("Error in DELETE /api/admin/marketplace/points/rules/[id]:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
