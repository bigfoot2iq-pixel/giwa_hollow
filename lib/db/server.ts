import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createDbClient, type DbClient } from "./client";
import type { D1Database } from "./d1";

/** Client for the ARIWA D1 database (binding `DB` in wrangler.jsonc). Server only. */
export async function createServiceClient(): Promise<DbClient> {
  const { env } = await getCloudflareContext({ async: true });
  const d1 = (env as unknown as { DB?: D1Database }).DB;
  if (!d1) throw new Error("DB is not configured. Add the D1 binding to wrangler.jsonc and redeploy.");
  return createDbClient(d1);
}
