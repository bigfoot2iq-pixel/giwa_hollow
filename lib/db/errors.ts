/**
 * Helpers for classifying database errors (see ERROR_CODES in d1.ts).
 */

/** True when the migrations in /migrations have not been applied yet. */
export function isMissingTableError(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === "42P01";
}

/** Table that stores public launchpad submissions. */
export const LAUNCHPAD_REQUESTS_TABLE = "litvm_launchpad_requests";

/** Migration that creates {@link LAUNCHPAD_REQUESTS_TABLE}. */
export const LAUNCHPAD_REQUESTS_MIGRATION =
  "migrations/0001_init.sql";
