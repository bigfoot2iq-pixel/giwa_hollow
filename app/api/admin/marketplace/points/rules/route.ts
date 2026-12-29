import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/db/server";
import { isMissingTableError } from "@/lib/db/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import { MARKETPLACE_POINTS_MIGRATION, POINT_RULES_TABLE } from "@/lib/marketplace/points";
import { ruleCreateSchema } from "@/lib/marketplace/points-schemas";
import { ruleFromRow } from "@/lib/marketplace/points-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

interface RuleRow {
  id: string;
  scope: string;
  activity: string;
  points: number;
  enabled: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export async function POST(request: NextRequest) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }

    const validation = ruleCreateSchema.safeParse(await request.json().catch(() => null));
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.issues[0]?.message ?? "Invalid rule", details: validation.error.issues },
        { status: 400, headers: NO_STORE },
      );
    }
    const input = validation.data;

    const db = await createServiceClient();
    const { data, error, status } = await db
      .from(POINT_RULES_TABLE)
      .insert({
        scope: input.scope,
        activity: input.activity,
        points: input.points,
        enabled: input.enabled ?? true,
      })
      .select("id, scope, activity, points, enabled, created_at, updated_at")
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json(
          { error: `Points are not set up yet. Apply ${MARKETPLACE_POINTS_MIGRATION}, then retry.`, setupRequired: true },
          { status: 503, headers: NO_STORE },
        );
      }
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "A rule already exists for this activity in this scope. Edit that rule instead." },
          { status: 409, headers: NO_STORE },
        );
      }
      console.error("[marketplace-points] rule create failed:", error);
      return NextResponse.json({ error: "Failed to create the points rule" }, { status: 500, headers: NO_STORE });
    }

    return NextResponse.json({ rule: ruleFromRow(data as RuleRow) }, { status: 201, headers: NO_STORE });
  } catch (error) {
    console.error("Error in POST /api/admin/marketplace/points/rules:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
