/**
 * Durable Object that runs the indexer engine on an alarm loop. Only the
 * Worker's cron handler can reach it (worker.ts); no public route does.
 */
import type { D1Database } from "../db/d1.ts";
import { ingestPoints, pointsSnapshot } from "../db/points.ts";
import { TICK_SECONDS } from "../marketplace/snapshot.ts";
import { Engine, type Bucket, type IndexerConfig, type Store } from "./engine.ts";

/* The few runtime types used here (the project has no @cloudflare/workers-types). */
interface SqlCursor {
  toArray(): Record<string, unknown>[];
}
interface DurableStorage {
  sql: { exec(query: string, ...bindings: unknown[]): SqlCursor };
  transactionSync<T>(run: () => T): T;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
}
interface DurableState {
  storage: DurableStorage;
}
interface AlarmInfo {
  isRetry: boolean;
  retryCount: number;
}
export interface IndexerNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string): Promise<Response> };
}

export interface IndexerEnv {
  MARKET_INDEXER?: IndexerNamespace;
  MEDIA_BUCKET?: unknown;
  /** The app's D1 database, for points. */
  DB?: D1Database;
  INDEXER_MARKETPLACE_ADDRESS?: string;
  INDEXER_DEPLOY_BLOCK?: string;
  INDEXER_LAUNCHPAD_ADDRESS?: string;
  INDEXER_ARIWA_TOKEN_ADDRESS?: string;
  INDEXER_SWAP_POOL_ADDRESS?: string;
  /** Comma-separated and tried first, before RPC_URL and the public endpoints. */
  INDEXER_RPC_URLS?: string;
  INDEXER_EXPLORER_URL?: string;
  RPC_URL?: string;
}

/** Answers eth_getLogs with an empty list for blocks that do have logs, so it is never used here. */
const INCOMPLETE_RPC = /\.pocket\.network/;
const PUBLIC_RPCS = ["https://sepolia-rpc.giwa.io", "https://sepolia-rpc-flashblocks.giwa.io"];
const MAX_BACKOFF_SECONDS = 300;

/** Null when the marketplace is not configured. */
export function readConfig(env: IndexerEnv): IndexerConfig | null {
  const address = (value: string | undefined) => value?.trim().toLowerCase() || undefined;
  const marketplace = address(env.INDEXER_MARKETPLACE_ADDRESS);
  const deployBlock = Number(env.INDEXER_DEPLOY_BLOCK);
  if (!marketplace || !Number.isSafeInteger(deployBlock) || deployBlock <= 0) return null;
  const rpcUrls = [...(env.INDEXER_RPC_URLS ?? "").split(","), env.RPC_URL ?? "", ...PUBLIC_RPCS]
    .map((u) => u.trim().replace(/\/+$/, ""))
    .filter((u) => u && !INCOMPLETE_RPC.test(u));
  return {
    marketplace,
    deployBlock,
    launchpad: address(env.INDEXER_LAUNCHPAD_ADDRESS),
    ariwaToken: address(env.INDEXER_ARIWA_TOKEN_ADDRESS),
    swapPool: address(env.INDEXER_SWAP_POOL_ADDRESS),
    // At most three, so a bad day still fits the free plan's 50 subrequests.
    rpcUrls: [...new Set(rpcUrls)].slice(0, 3),
    explorerUrl: env.INDEXER_EXPLORER_URL?.replace(/\/+$/, "") || undefined,
  };
}

function createStore(storage: DurableStorage): Store {
  storage.sql.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID");
  return {
    get(key) {
      const [row] = storage.sql.exec("SELECT v FROM kv WHERE k = ?", key).toArray();
      return row?.v as string | undefined;
    },
    range(from, to, limit = 10_000) {
      return storage.sql
        .exec("SELECT k, v FROM kv WHERE k >= ? AND k < ? ORDER BY k LIMIT ?", from, to, limit)
        .toArray()
        .map((row) => [row.k as string, row.v as string]);
    },
    commit(changes) {
      storage.transactionSync(() => {
        for (const [key, value] of changes) {
          if (value === null) storage.sql.exec("DELETE FROM kv WHERE k = ?", key);
          else storage.sql.exec("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", key, value);
        }
      });
    },
  };
}

export class MarketIndexer {
  private readonly storage: DurableStorage;
  private readonly engine: Engine | null;
  private running = false;
  private failures = 0;

  constructor(state: DurableState, env: IndexerEnv) {
    this.storage = state.storage;
    const config = readConfig(env);
    const d1 = env.DB;
    this.engine =
      config && env.MEDIA_BUCKET
        ? new Engine({
            config,
            store: createStore(state.storage),
            bucket: env.MEDIA_BUCKET as Bucket,
            points: d1 && { ingest: (events) => ingestPoints(d1, events), snapshot: () => pointsSnapshot(d1) },
            fetch: (url, init) => fetch(url, init),
            now: () => Math.floor(Date.now() / 1000),
            warn: (text) => console.warn(`[market-indexer] ${text}`),
          })
        : null;
  }

  /** Called by cron: start the loop, or restart it if it ever died. */
  async fetch(): Promise<Response> {
    if (!this.engine) return new Response("not configured", { status: 503 });
    // While a run is in progress there is no alarm, and it sets its own.
    if (!this.running && (await this.storage.getAlarm()) === null) await this.storage.setAlarm(Date.now());
    return new Response("ok");
  }

  async alarm(info?: AlarmInfo): Promise<void> {
    if (!this.engine) return;
    const started = Date.now();
    this.running = true;
    let delay = TICK_SECONDS;
    try {
      // isRetry: the previous run was killed (CPU limit, eviction). Do less.
      delay = await this.engine.tick(Boolean(info?.isRetry));
      this.failures = 0;
    } catch (error) {
      this.failures += 1;
      delay = Math.min(MAX_BACKOFF_SECONDS, 5 * 2 ** (this.failures - 1));
      console.error(`[market-indexer] run failed, next in ${delay}s:`, error);
    } finally {
      await this.storage.setAlarm(Math.max(Date.now() + 500, started + delay * 1000));
      this.running = false;
    }
  }
}

/** Make sure the single indexer is running. */
export async function ensureIndexer(env: IndexerEnv): Promise<void> {
  if (!env.MARKET_INDEXER) return;
  const response = await env.MARKET_INDEXER.get(env.MARKET_INDEXER.idFromName("main")).fetch("https://market-indexer/ensure");
  if (!response.ok) console.error(`[market-indexer] not started: ${await response.text()}`);
}
