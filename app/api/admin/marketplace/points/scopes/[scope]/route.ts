import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { isMissingTableError } from "@/lib/supabase/errors";
import { verifyAdminSignature } from "@/lib/utils/auth";
import {
  MARKETPLACE_POINTS_MIGRATION,
  POINT_SCOPES,
  POINT_SCOPES_TABLE,
  scopeUpdateSchema,
  type PointScope,
} from "@/lib/marketplace/points";
import { scopeFromRow } from "@/lib/marketplace/points-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

interface ScopeRow {
  scope: string;
  enabled: boolean;
  window_hours: number | string;
  updated_at?: string | null;
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ scope: string }> }) {
  try {
    if (!(await verifyAdminSignature(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const { scope } = await params;
    if (!(POINT_SCOPES as readonly string[]).includes(scope)) {
      return NextResponse.json({ error: "Unknown points scope" }, { status: 400, headers: NO_STORE });
    }

    const validation = scopeUpdateSchema.safeParse(await request.json().catch(() => null));
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.issues[0]?.message ?? "Invalid interval settings", details: validation.error.issues },
        { status: 400, headers: NO_STORE },
      );
    }
    const update = validation.data;

    const supabase = await createServiceClient();
    const existingResult = await supabase
      .from(POINT_SCOPES_TABLE)
      .select("scope, enabled, window_hours, updated_at")
      .eq("scope", scope)
      .maybeSingle();
    if (existingResult.error) {
      if (isMissingTableError(existingResult.error, existingResult.status)) {
        return NextResponse.json(
          { error: `Points are not set up yet. Apply ${MARKETPLACE_POINTS_MIGRATION}, then retry.`, setupRequired: true },
          { status: 503, headers: NO_STORE },
        );
      }
      throw existingResult.error;
    }

    const existing = existingResult.data as ScopeRow | null;
    const enabled = update.enabled ?? existing?.enabled ?? true;
    const windowHours =
      update.windowHours !== undefined
        ? update.windowHours
        : Number(existing?.window_hours ?? 24);

    const { data, error, status } = await supabase
      .from(POINT_SCOPES_TABLE)
      .upsert(
        {
          scope,
          enabled,
          window_hours: windowHours,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "scope" },
      )
      .select("scope, enabled, window_hours, updated_at")
      .single();

    if (error) {
      if (isMissingTableError(error, status)) {
        return NextResponse.json(
          { error: `Points are not set up yet. Apply ${MARKETPLACE_POINTS_MIGRATION}, then retry.`, setupRequired: true },
          { status: 503, headers: NO_STORE },
        );
      }
      console.error("[marketplace-points] scope update failed:", error);
      return NextResponse.json({ error: "Failed to save the points interval" }, { status: 500, headers: NO_STORE });
    }

    return NextResponse.json(
      { scope: scopeFromRow(data as ScopeRow), scopeCode: scope as PointScope },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error("Error in PATCH /api/admin/marketplace/points/scopes/[scope]:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
