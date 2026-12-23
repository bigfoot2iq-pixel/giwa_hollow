/** Opens the production ARIWA database for the scripts in this folder. Needs `wrangler login`. */
import { getPlatformProxy, unstable_readConfig } from "wrangler";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDbClient, type DbClient } from "../lib/db/client.ts";
import type { D1Database } from "../lib/db/d1.ts";

export async function openDb(): Promise<{ db: DbClient; close: () => Promise<void> }> {
  const { d1_databases, compatibility_date } = unstable_readConfig({ config: "wrangler.jsonc" });
  // The app config would also start its other bindings; only the database is needed.
  const configPath = path.join(mkdtempSync(path.join(tmpdir(), "ariwa-d1-")), "wrangler.json");
  writeFileSync(
    configPath,
    JSON.stringify({ name: "ariwa-scripts", compatibility_date, d1_databases: d1_databases.map((d) => ({ ...d, remote: true })) }),
  );
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath, persist: false });
  return { db: createDbClient(proxy.env.DB), close: () => proxy.dispose() };
}
