import { NextResponse } from "next/server";
import type { ZodError } from "zod";
import { isMissingTableError } from "@/lib/db/errors";
import type { DbError } from "@/lib/db/d1";
import { jsonError } from "./api-auth";

export const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

export function invalidBody(error: ZodError): NextResponse {
  return jsonError(error.issues[0]?.message ?? "Invalid request body", 400);
}

/** Response for a failed query on the launchpad collection tables. */
export function dropDbError(error: DbError, action: string): NextResponse {
  // 42703: the table exists, but a later migration has not added its column yet.
  if (isMissingTableError(error) || error.code === "42703") {
    return jsonError("The launchpad database is out of date. Run npm run db:migrate, then retry.", 503);
  }
  if (error.code === "23505") {
    return jsonError(
      /contract_address/.test(error.message)
        ? "That contract already belongs to another collection."
        : "Another collection already uses that page link.",
      409,
    );
  }
  console.error(`Could not ${action}:`, error);
  return jsonError(`Could not ${action}.`, 500);
}
