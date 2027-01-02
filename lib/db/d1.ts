/**
 * Cloudflare D1 basics shared by the query builder (client.ts) and the
 * hand-written operations (operations.ts, points.ts). No imports, so the
 * Durable Object and the node test runner can load it directly.
 */

/* The D1 surface used here (the project has no @cloudflare/workers-types). */
export interface D1Result {
  results: Record<string, unknown>[];
}
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  all(): Promise<D1Result>;
}
export interface D1Database {
  prepare(sql: string): D1Statement;
  /** Runs the statements in order in one transaction. */
  batch(statements: D1Statement[]): Promise<D1Result[]>;
}

export interface DbError {
  code: string;
  message: string;
  details: string | null;
  hint: string | null;
}

/** Postgres / PostgREST codes, which the routes already branch on. */
const ERROR_CODES: [RegExp, string][] = [
  [/UNIQUE constraint failed/i, "23505"],
  [/FOREIGN KEY constraint failed/i, "23503"],
  [/NOT NULL constraint failed/i, "23502"],
  [/CHECK constraint failed/i, "23514"],
  [/no such table/i, "42P01"],
  [/no such column|has no column named/i, "42703"],
];

export function toDbError(error: unknown): DbError {
  if (error && typeof error === "object" && "code" in error && "hint" in error) return error as DbError;
  const message = error instanceof Error ? error.message : String(error);
  const code = ERROR_CODES.find(([pattern]) => pattern.test(message))?.[1] ?? "XX000";
  return { code, message, details: null, hint: null };
}

const UTC_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6})\d*)?(?:Z|\+00(?::?00)?)$/;

/** UTC with exactly six fractional digits, so stored timestamps compare as text. */
export function toTimestamp(value: string | number | Date): string {
  const utc = typeof value === "string" ? UTC_TIMESTAMP.exec(value) : null;
  if (utc) return `${utc[1]}T${utc[2]}.${(utc[3] ?? "").padEnd(6, "0")}Z`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw { code: "22007", message: `Invalid timestamp: ${String(value)}`, details: null, hint: null } satisfies DbError;
  }
  return date.toISOString().replace("Z", "000Z");
}

export const isTimestampColumn = (column: string): boolean => /_(at|date|timestamp)$/.test(column);

const BOOLEAN_COLUMNS = new Set(["enabled", "is_registered", "is_whitelisted", "id_waitlisted", "free_mint_reserved", "published", "auto_open"]);
const JSON_COLUMNS = new Set(["details", "form", "upload_roots"]);

/** SQLite has neither booleans nor a JSON type; turn those columns back. */
export function fromRow(row: Record<string, unknown>): Record<string, unknown> {
  for (const column of Object.keys(row)) {
    const value = row[column];
    if (value === null) continue;
    if (BOOLEAN_COLUMNS.has(column)) row[column] = value !== 0;
    else if (JSON_COLUMNS.has(column)) row[column] = JSON.parse(String(value));
  }
  return row;
}

/** A JavaScript value as D1 can bind it for `column`. */
export function toColumn(column: string, value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (isTimestampColumn(column)) return toTimestamp(value as string);
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "object") return JSON.stringify(value);
  return value;
}
