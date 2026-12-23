/**
 * One-off: copies the ARIWA tables from the old Supabase project into D1. Only
 * reads from Supabase. See "Moving from Supabase" in README.md.
 *
 *   node --experimental-strip-types scripts/import-supabase.mts --out import.sql           full copy
 *   node --experimental-strip-types scripts/import-supabase.mts --out delta.sql --delta    catch up after the switch
 *   npx wrangler d1 execute ariwa --remote --file import.sql
 *   node --experimental-strip-types scripts/import-supabase.mts --compare                  row counts and sums
 *
 * The delta never overwrites a row that is newer in D1, and applies the award
 * interval, so points given by both databases during the switch count once.
 * The files hold contact details: delete them afterwards.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isTimestampColumn, toColumn } from "../lib/db/d1.ts";

for (const line of readFileSync(".env.local", "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1");
}
const URL_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_BASE || !KEY) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed in .env.local");

type Row = Record<string, unknown>;
/** Order satisfies foreign keys. `newer` is when a delta row replaces the one in D1. */
const TABLES: { table: string; key: string; order: string; newer?: string }[] = [
  { table: "litvm_raffle_raffles", key: "id", order: "created_at,id", newer: "excluded.updated_at > updated_at" },
  { table: "litvm_raffle_prizes", key: "id", order: "created_at,id" },
  { table: "litvm_raffle_entries", key: "raffle_id, wallet_address", order: "created_at,id", newer: "excluded.entry_count > entry_count" },
  { table: "litvm_raffle_winners", key: "id", order: "created_at,id" },
  { table: "litvm_raffle_transactions", key: "id", order: "created_at,id" },
  { table: "litvm_raffle_users", key: "wallet_address", order: "wallet_address", newer: "excluded.updated_at > updated_at" },
  { table: "litvm_raffle_admin", key: "wallet_address", order: "wallet_address" },
  { table: "litvm_raffle_admin_logs", key: "id", order: "created_at,id" },
  { table: "litvm_raffle_config", key: "key", order: "key", newer: "excluded.updated_at > updated_at" },
  { table: "litvm_raffle_game_users", key: "wallet_address", order: "created_at,id", newer: "excluded.updated_at > updated_at" },
  { table: "litvm_raffle_game_sessions", key: "id", order: "created_at,id", newer: "status = 'active' AND excluded.status <> 'active'" },
  { table: "litvm_launchpad_requests", key: "id", order: "created_at,id", newer: "excluded.updated_at > updated_at" },
  { table: "marketplace_collection_requests", key: "id", order: "created_at,id", newer: "excluded.updated_at > updated_at" },
  { table: "marketplace_point_scopes", key: "scope", order: "scope", newer: "excluded.updated_at > updated_at" },
  { table: "marketplace_point_rules", key: "scope, activity", order: "created_at,id", newer: "excluded.updated_at > updated_at" },
  { table: "marketplace_point_events", key: "event_key", order: "id" },
];
const MAX_STATEMENT = 60_000;
const PAGE = 1000;

async function read(table: string, order: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (;;) {
    const response = await fetch(`${URL_BASE}/rest/v1/${table}?select=*&order=${order}&limit=${PAGE}&offset=${rows.length}`, {
      headers: { apikey: KEY!, authorization: `Bearer ${KEY}` },
    });
    if (!response.ok) throw new Error(`${table} ${response.status}: ${await response.text()}`);
    const page = (await response.json()) as Row[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

function literal(column: string, value: unknown): string {
  const stored = toColumn(column, value);
  if (stored === null) return "NULL";
  if (typeof stored === "number") return String(stored);
  const text = String(stored);
  // The file is split on line ends by some tools; keep every statement on one line.
  return `'${text.replaceAll("'", "''")}'`.replace(/[\r\n]+/g, (breaks) => `'${[...breaks].map((c) => `||char(${c.charCodeAt(0)})`).join("")}||'`);
}

async function exportSql(out: string, delta: boolean): Promise<void> {
  const statements: string[] = [];
  if (!delta) statements.push("DELETE FROM marketplace_point_rules;", "DELETE FROM litvm_raffle_config;");
  for (const { table, key, order, newer } of TABLES) {
    const rows = await read(table, order);
    console.log(`${table}: ${rows.length}`);
    if (!rows.length) continue;
    const isEvents = table === "marketplace_point_events";
    // Ledger ids are only an order, and D1 hands out its own after the switch.
    const columns = Object.keys(rows[0]).filter((column) => !(isEvents && column === "id"));
    const keys = key.split(", ");
    const updates = columns.filter((column) => column !== "id" && !keys.includes(column));
    const replace = newer && (delta || table === "marketplace_point_scopes");
    const conflict = replace
      ? `DO UPDATE SET ${updates.map((c) => `${c} = excluded.${c}`).join(", ")}${delta ? ` WHERE ${newer}` : ""}`
      : "DO NOTHING";

    if (isEvents && delta) {
      for (const row of rows) {
        const at = Date.parse(String(row.event_timestamp));
        // Only the last two days can have been awarded by both databases.
        if (at < Date.now() - 48 * 3600_000) continue;
        statements.push(
          `INSERT INTO ${table} (${columns.join(", ")}) SELECT ${columns.map((c) => literal(c, row[c])).join(", ")} ` +
            `WHERE NOT EXISTS (SELECT 1 FROM ${table} e JOIN marketplace_point_scopes s ON s.scope = e.scope ` +
            `WHERE e.wallet = ${literal("wallet", row.wallet)} AND e.scope = ${literal("scope", row.scope)} AND e.activity = ${literal("activity", row.activity)} ` +
            `AND e.event_timestamp > strftime('%Y-%m-%dT%H:%M:%f', ${literal("event_timestamp", row.event_timestamp)}, '-' || s.window_hours || ' hours') || '000Z') ` +
            `ON CONFLICT (${key}) DO NOTHING;`,
        );
      }
      continue;
    }

    const head = `INSERT INTO ${table} (${columns.join(", ")}) VALUES `;
    const tail = ` ON CONFLICT (${key}) ${conflict};`;
    let values: string[] = [];
    let size = 0;
    const flush = () => {
      if (values.length) statements.push(head + values.join(",") + tail);
      values = [];
      size = 0;
    };
    for (const row of rows) {
      const tuple = `(${columns.map((column) => literal(column, row[column])).join(",")})`;
      // SQLite allows 500 terms in a compound select, which is what this becomes.
      if (size + tuple.length > MAX_STATEMENT || values.length >= 400) flush();
      values.push(tuple);
      size += tuple.length;
    }
    flush();
  }
  writeFileSync(out, statements.join("\n") + "\n", { mode: 0o600 });
  console.log(`${statements.length} statements -> ${out}`);
}

/** Compare each column of every table; numbers by sum, text by total length. */
async function compare(where: "--remote" | "--local"): Promise<void> {
  for (const { table, order } of [...TABLES, { table: "marketplace_point_totals", order: "wallet,scope" }, { table: "marketplace_point_wallets", order: "wallet" }]) {
    const rows = await read(table, order);
    const columns = rows.length ? Object.keys(rows[0]).filter((c) => !(table === "marketplace_point_events" && c === "id")) : [];
    // JSON is stored with different spacing.
    const checked = columns.filter((column) => column !== "details");
    const sum = (column: string) =>
      rows.reduce((total, row) => {
        const value = toColumn(column, row[column]);
        if (value === null) return total;
        return total + (typeof value === "number" ? value : isTimestampColumn(column) ? Date.parse(String(value)) / 1000 | 0 : [...String(value)].length);
      }, 0);
    const sql = `SELECT COUNT(*) AS n${checked
      .map((c) => `, COALESCE(SUM(${isTimestampColumn(c) ? `unixepoch(${c})` : `CASE typeof(${c}) WHEN 'integer' THEN ${c} ELSE length(${c}) END`}), 0) AS ${c}`)
      .join("")} FROM ${table}`;
    const answer = JSON.parse(
      execFileSync("npx", ["wrangler", "d1", "execute", "ariwa", where, "--json", "--command", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).replace(/^[^[]*/, ""),
    )[0].results[0] as Record<string, number>;
    const wrong = checked.filter((column) => answer[column] !== sum(column));
    console.log(`${answer.n === rows.length && !wrong.length ? "same " : "DIFF "} ${table}: supabase ${rows.length}, d1 ${answer.n}${wrong.length ? ` (${wrong.map((c) => `${c} ${sum(c)}/${answer[c]}`).join(", ")})` : ""}`);
  }
}

const args = process.argv.slice(2);
const out = args[args.indexOf("--out") + 1];
if (args.includes("--compare")) await compare(args.includes("--local") ? "--local" : "--remote");
else if (args.includes("--out") && out) await exportSql(out, args.includes("--delta"));
else throw new Error("Use --out <file> [--delta] or --compare [--local]");
