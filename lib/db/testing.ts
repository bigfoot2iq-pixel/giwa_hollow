/** D1 on top of node:sqlite with the real migrations applied. Tests only. */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { D1Database, D1Result, D1Statement } from "./d1.ts";

/* The installed @types/node predates node:sqlite. */
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): Record<string, unknown>[] };
}
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };

interface TestStatement extends D1Statement {
  run(): D1Result;
}

export function testDatabase(): { d1: D1Database; sqlite: Sqlite } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  const migrations = new URL("../../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).sort()) sqlite.exec(readFileSync(new URL(file, migrations), "utf8"));

  const prepare = (sql: string, values: unknown[] = []): TestStatement => ({
    bind: (...next) => prepare(sql, next),
    run: () => {
      if (values.length > 100) throw new Error("too many SQL variables");
      return { results: sqlite.prepare(sql).all(...values).map((row) => ({ ...row })) };
    },
    async all() {
      return this.run();
    },
  });
  const run = (statement: D1Statement) => (statement as TestStatement).run();
  return {
    sqlite,
    d1: {
      prepare,
      async batch(statements) {
        sqlite.exec("BEGIN");
        try {
          const results = statements.map(run);
          sqlite.exec("COMMIT");
          return results;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
}
