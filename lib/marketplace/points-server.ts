/**
 * Server-side marketplace points engine.
 *
 * The marketplace itself is read client-side from chain logs. Points need a
 * durable, idempotent ledger, so this module scans the relevant on-chain logs
 * (through the same explorer/RPC path as the marketplace UI), resolves each
 * event's scope/window/rule, and appends it to Supabase exactly once per log.
 */
import { decodeEventLog, encodeEventTopics, type Address, type Hex } from "viem";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { AriwaSwapPoolABI } from "@/lib/contracts/AriwaSwapPoolABI";
import { createServiceClient } from "@/lib/supabase/server";
import {
  decodeMarketLog,
  fetchLogs,
  blockAtTime,
  TRANSFER_TOPIC,
  type RawLog,
} from "./activity";
import { LAUNCHPAD_NFT_ADDRESS, SWAP_POOL_ADDRESS } from "@/lib/contracts/config";
import {
  ARIWA_TOKEN_ADDRESS,
  MARKETPLACE_ADDRESS,
  MARKETPLACE_DEPLOY_BLOCK,
} from "./config";
import { parseCollectionMetadata } from "./metadata";
import {
  DEFAULT_POINT_WINDOW_HOURS,
  POINT_BALANCES_VIEW,
  POINT_EVENTS_TABLE,
  POINT_RULES_TABLE,
  POINT_SCOPES_TABLE,
  POINT_SYNC_TABLE,
  canAwardWithinInterval,
  classifyPointScope,
  normalizePointWindowHours,
  pointAwardKey,
  pointEventKey,
  resolvePointAward,
  sumWalletPoints,
  emptyWalletPoints,
  isMissingFunctionError,
  toIngestEvent,
  type AwardCandidate,
  type AwardableEvent,
  type PointActivity,
  type PointEvent,
  type PointRule,
  type PointScope,
  type PointScopeConfig,
  type PointSyncState,
  type WalletPoints,
} from "./points";
import { serverClient } from "./server";
import { POINTS_INGEST_RPC } from "./snapshot";

type DbClient = Awaited<ReturnType<typeof createServiceClient>>;

/** Minimum gap between automatic public syncs; admin sync bypasses it. */
const PUBLIC_SYNC_THROTTLE_MS = 60_000;
const MAX_POINT_PAGES = 30;
const MAX_TRANSFER_PAGES = 12;
const INSERT_BATCH = 500;
const ZERO_ADDRESS = /^0x0{40}$/i;

interface ScopeRow {
  scope: string;
  enabled: boolean;
  window_hours: number | string;
  updated_at?: string | null;
}

interface RuleRow {
  id: string;
  scope: string;
  activity: string;
  points: number;
  enabled: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

interface EventRow {
  id?: number;
  event_key: string;
  wallet: string;
  scope: string;
  activity: string;
  collection: string;
  token_id: string | null;
  points: number;
  rule_id?: string | null;
  tx_hash: string;
  block_number: number | string | null;
  event_timestamp: string;
  created_at?: string | null;
}

interface SyncRow {
  id: number;
  last_synced_at: string | null;
  last_error: string | null;
  updated_at?: string | null;
}

const isoToSeconds = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

const secondsToIso = (seconds: number): string => new Date(seconds * 1000).toISOString();

export function scopeFromRow(row: ScopeRow): PointScopeConfig {
  return {
    scope: row.scope as PointScope,
    enabled: Boolean(row.enabled),
    windowHours: normalizePointWindowHours(row.window_hours ?? DEFAULT_POINT_WINDOW_HOURS),
    updatedAt: row.updated_at ?? null,
  };
}

export function ruleFromRow(row: RuleRow): PointRule {
  return {
    id: row.id,
    scope: row.scope as PointScope,
    activity: row.activity as PointActivity,
    points: Number(row.points),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function mapEvent(row: EventRow): PointEvent {
  return {
    id: row.id,
    eventKey: row.event_key,
    wallet: row.wallet,
    scope: row.scope as PointScope,
    activity: row.activity as PointActivity,
    collection: row.collection,
    tokenId: row.token_id,
    points: Number(row.points),
    ruleId: row.rule_id ?? null,
    txHash: row.tx_hash,
    blockNumber: row.block_number !== null && row.block_number !== undefined ? Number(row.block_number) : null,
    eventTimestamp: isoToSeconds(row.event_timestamp) ?? 0,
    createdAt: row.created_at ?? null,
  };
}

export interface PointsConfig {
  scopes: PointScopeConfig[];
  rules: PointRule[];
  sync: PointSyncState;
}

/** Read scope windows, activity rules and sync state. Throws on missing tables. */
export async function loadPointsConfig(supabase: DbClient): Promise<PointsConfig> {
  const [scopeResult, ruleResult, syncResult] = await Promise.all([
    supabase.from(POINT_SCOPES_TABLE).select("scope, enabled, window_hours, updated_at"),
    supabase.from(POINT_RULES_TABLE).select("id, scope, activity, points, enabled, created_at, updated_at").order("created_at", { ascending: true }),
    supabase.from(POINT_SYNC_TABLE).select("id, last_synced_at, last_error").eq("id", 1).maybeSingle(),
  ]);
  if (scopeResult.error) throw scopeResult.error;
  if (ruleResult.error) throw ruleResult.error;
  if (syncResult.error) throw syncResult.error;

  const scopesByCode = new Map((scopeResult.data ?? []).map((row) => [row.scope, scopeFromRow(row as ScopeRow)]));
  // The migration seeds both scopes; fall back defensively if a row is missing.
  const scopes: PointScopeConfig[] = (["ariwa", "other"] as const).map(
    (scope) =>
      scopesByCode.get(scope) ?? {
        scope,
        enabled: true,
        windowHours: DEFAULT_POINT_WINDOW_HOURS,
        updatedAt: null,
      },
  );
  const syncRow = syncResult.data as SyncRow | null;
  return {
    scopes,
    rules: (ruleResult.data ?? []).map((row) => ruleFromRow(row as RuleRow)),
    sync: {
      lastSyncedAt: isoToSeconds(syncRow?.last_synced_at),
      lastError: syncRow?.last_error ?? null,
    },
  };
}

/** Wallet points totals plus its most recent point awards. */
export async function loadWalletPoints(
  supabase: DbClient,
  wallet?: string | null,
): Promise<{ wallet: WalletPoints | null; events: PointEvent[] }> {
  if (!wallet) return { wallet: null, events: [] };
  const walletLower = wallet.toLowerCase();
  const [balanceResult, eventsResult] = await Promise.all([
    supabase.from(POINT_BALANCES_VIEW).select("scope, points").eq("wallet", walletLower),
    supabase
      .from(POINT_EVENTS_TABLE)
      .select("id, event_key, wallet, scope, activity, collection, token_id, points, rule_id, tx_hash, block_number, event_timestamp, created_at")
      .eq("wallet", walletLower)
      .order("event_timestamp", { ascending: false })
      .limit(25),
  ]);
  if (balanceResult.error) throw balanceResult.error;
  if (eventsResult.error) throw eventsResult.error;
  const rows = (balanceResult.data ?? []) as Array<{ scope: string; points: number | string }>;
  return {
    wallet: rows.length > 0 ? sumWalletPoints(rows) : emptyWalletPoints(),
    events: ((eventsResult.data ?? []) as EventRow[]).map(mapEvent),
  };
}

interface ServerCollection {
  address: Address;
  slug: string;
}

async function fetchServerCollections(
  client: ReturnType<typeof serverClient>,
): Promise<ServerCollection[]> {
  if (!MARKETPLACE_ADDRESS) return [];
  const result = (await client.readContract({
    address: MARKETPLACE_ADDRESS,
    abi: AriwaMarketplaceABI,
    functionName: "getCollections",
  })) as readonly [readonly Address[], readonly { metadata: string }[]];
  const [addresses, raw] = result;
  return addresses.map((address, index) => ({
    address,
    slug: parseCollectionMetadata(raw[index]?.metadata ?? "", address).slug,
  }));
}

function topicToAddress(topic: Hex | undefined): Address | null {
  if (!topic || !/^0x[0-9a-fA-F]{64}$/.test(topic)) return null;
  return `0x${topic.slice(-40)}`.toLowerCase() as Address;
}

function transferEvents(
  logs: RawLog[],
  collection: ServerCollection,
  saleTxHashes: Set<string>,
  needed: Set<PointActivity>,
  slugByAddress: Map<string, string>,
): AwardableEvent[] {
  const out: AwardableEvent[] = [];
  for (const log of logs) {
    if (log.topics.length < 4) continue; // ERC-20 transfers have no tokenId topic
    const from = topicToAddress(log.topics[1]);
    const to = topicToAddress(log.topics[2]);
    if (!from || !to) continue;
    const isMint = ZERO_ADDRESS.test(from);
    const kind: PointActivity = isMint ? "mint" : "transfer";
    if (!needed.has(kind)) continue;
    // A marketplace sale emits an ERC-721 Transfer in the same transaction.
    // Never award a transfer rule for the settlement of a sale.
    if (!isMint && saleTxHashes.has(log.transactionHash.toLowerCase())) continue;
    const timestamp = log.timestamp ?? 0;
    if (!timestamp) continue;
    let tokenId: string | null = null;
    try {
      tokenId = BigInt(log.topics[3]).toString();
    } catch {
      continue;
    }
    out.push({
      eventKey: pointEventKey(log.transactionHash, log.logIndex, kind),
      kind,
      collection: collection.address,
      collectionSlug: slugByAddress.get(collection.address.toLowerCase()) ?? collection.slug,
      from,
      to,
      tokenId,
      txHash: log.transactionHash,
      blockNumber: log.blockNumber,
      timestamp,
    });
  }
  return out;
}

/**
 * Award through the database, which applies intervals itself. Null when the
 * function does not exist yet and the caller has to do it.
 */
export async function ingestCandidates(
  supabase: Pick<DbClient, "rpc">,
  candidates: readonly AwardCandidate[],
): Promise<number | null> {
  let awarded = 0;
  for (let i = 0; i < candidates.length; i += INSERT_BATCH) {
    const { data, error } = await supabase.rpc(POINTS_INGEST_RPC, {
      events: candidates.slice(i, i + INSERT_BATCH).map(toIngestEvent),
    });
    if (error) {
      if (i === 0 && isMissingFunctionError(error)) return null;
      throw error;
    }
    awarded += Number(data ?? 0);
  }
  return awarded;
}

/** Pre-migration path: intervals checked here, then a plain upsert. */
async function insertCandidates(
  supabase: DbClient,
  candidates: readonly AwardCandidate[],
  activeScopes: readonly PointScopeConfig[],
  maxWindowSeconds: number,
): Promise<number> {
  const windowByScope = new Map(
    activeScopes.map((scope) => [scope.scope, normalizePointWindowHours(scope.windowHours)]),
  );
  const latestAwards = await loadLatestAwardTimestamps(
    supabase,
    activeScopes.map((scope) => scope.scope),
    candidates.map(({ award }) => award.wallet),
    Math.min(...candidates.map(({ event }) => event.timestamp)) - maxWindowSeconds,
  );

  const rows: Array<Record<string, unknown>> = [];
  for (const { event, award } of candidates) {
    const key = pointAwardKey(award.wallet, award.scope, award.activity);
    const windowHours = windowByScope.get(award.scope) ?? DEFAULT_POINT_WINDOW_HOURS;
    if (!canAwardWithinInterval(latestAwards.get(key), event.timestamp, windowHours)) {
      continue;
    }
    latestAwards.set(key, event.timestamp);
    rows.push({
      event_key: event.eventKey,
      wallet: award.wallet,
      scope: award.scope,
      activity: award.activity,
      collection: event.collection.toLowerCase(),
      token_id: event.tokenId !== undefined && event.tokenId !== null ? String(event.tokenId) : null,
      points: award.points,
      rule_id: award.ruleId,
      tx_hash: event.txHash ?? event.eventKey.split(":")[0],
      block_number: event.blockNumber !== undefined && event.blockNumber !== null ? Number(event.blockNumber) : null,
      event_timestamp: secondsToIso(event.timestamp),
    });
  }

  let awarded = 0;
  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    const batch = rows.slice(i, i + INSERT_BATCH);
    const { data, error } = await supabase
      .from(POINT_EVENTS_TABLE)
      .upsert(batch, { onConflict: "event_key", ignoreDuplicates: true })
      .select("id");
    if (error) throw error;
    awarded += data?.length ?? 0;
  }
  return awarded;
}

export interface SyncResult extends PointSyncState {
  skipped: boolean;
  scanned: number;
  awarded: number;
}

/**
 * Scan marketplace events in the active scopes' windows and append awards to
 * the ledger. Idempotent: re-running never duplicates an event. With
 * `force: false` (public requests) concurrent traffic is throttled.
 */
export async function syncMarketplacePoints(
  supabase: DbClient,
  options: { force?: boolean; now?: number; skipThrottle?: boolean } = {},
): Promise<SyncResult> {
  const config = await loadPointsConfig(supabase);
  const now = options.now ?? Math.floor(Date.now() / 1000);

  if (
    !options.force &&
    !options.skipThrottle &&
    config.sync.lastSyncedAt !== null &&
    Date.now() - config.sync.lastSyncedAt * 1000 < PUBLIC_SYNC_THROTTLE_MS
  ) {
    return { ...config.sync, skipped: true, scanned: 0, awarded: 0 };
  }

  const activeScopes = config.scopes.filter((scope) => {
    if (!scope.enabled) return false;
    return config.rules.some(
      (rule) => rule.scope === scope.scope && rule.enabled && rule.points > 0,
    );
  });
  const activeRules = config.rules.filter(
    (rule) => rule.enabled && rule.points > 0 && activeScopes.some((scope) => scope.scope === rule.scope),
  );

  const finish = async (error: string | null) => {
    const syncedAt = new Date().toISOString();
    await supabase
      .from(POINT_SYNC_TABLE)
      .upsert({ id: 1, last_synced_at: syncedAt, last_error: error, updated_at: syncedAt }, { onConflict: "id" });
  };

  if (activeScopes.length === 0 || activeRules.length === 0 || !MARKETPLACE_ADDRESS) {
    await finish(null);
    return {
      lastSyncedAt: now,
      lastError: null,
      skipped: false,
      scanned: 0,
      awarded: 0,
    };
  }

  try {
    const needed = new Set<PointActivity>(activeRules.map((rule) => rule.activity));
    const client = serverClient();

    // Scan the widest active rolling interval. Block lookups are rounded to the
    // hour so repeated syncs reuse the same cached block.
    let scanStart = now;
    let maxWindowSeconds = 0;
    for (const scope of activeScopes) {
      const seconds = normalizePointWindowHours(scope.windowHours) * 3600;
      maxWindowSeconds = Math.max(maxWindowSeconds, seconds);
      scanStart = Math.min(scanStart, now - seconds);
    }
    const scanStartHour = Math.floor(scanStart / 3600) * 3600;
    let fromBlock = MARKETPLACE_DEPLOY_BLOCK;
    const windowBlock = await blockAtTime(scanStartHour);
    if (windowBlock !== undefined && windowBlock > fromBlock) fromBlock = windowBlock;
    const toBlock: bigint | null = null;

    const needTransfers = needed.has("transfer") || needed.has("mint");
    const needCollections = needTransfers || !LAUNCHPAD_NFT_ADDRESS;
    let collections: ServerCollection[] = [];
    if (needCollections) {
      try {
        collections = await fetchServerCollections(client);
      } catch (error) {
        console.warn("[marketplace-points] collection registry read failed", error);
      }
    }
    const launchpadAddress = LAUNCHPAD_NFT_ADDRESS;
    if (launchpadAddress && !collections.some((c) => c.address.toLowerCase() === launchpadAddress.toLowerCase())) {
      collections = [...collections, { address: launchpadAddress, slug: "ariwa" }];
    }
    const slugByAddress = new Map(collections.map((c) => [c.address.toLowerCase(), c.slug]));
    const ariwaAddress =
      launchpadAddress ?? collections.find((c) => c.slug === "ariwa")?.address ?? null;

    const collected = new Map<string, AwardableEvent>();
    const saleTxHashes = new Set<string>();
    const range = {
      address: MARKETPLACE_ADDRESS,
      fromBlock,
      ...(toBlock !== null ? { toBlock } : {}),
    };

    // Marketplace events: Sale, Listed and OfferMade (decoded into item and
    // collection offers). A Sale log can award both sides of the trade: the
    // buyer under `sale` and the seller under `sell`. Sale logs are also read
    // when transfer rules exist so sale settlement transfers are excluded.
    const fetchSale = needed.has("sale") || needed.has("sell") || needed.has("transfer");
    const marketQueries: Array<{ eventName: "Sale" | "Listed" | "OfferMade"; enabled: boolean }> = [
      { eventName: "Sale", enabled: fetchSale },
      { eventName: "Listed", enabled: needed.has("listing") },
      { eventName: "OfferMade", enabled: needed.has("offer") || needed.has("collection_offer") },
    ];

    for (const query of marketQueries) {
      if (!query.enabled) continue;
      const topic = encodeEventTopics({
        abi: AriwaMarketplaceABI,
        eventName: query.eventName,
      })[0] as Hex;
      const logs = await fetchLogs(
        client,
        { ...range, topics: [topic] },
        MAX_POINT_PAGES,
      );
      for (const log of logs) {
        const item = decodeMarketLog(log);
        if (!item) continue;
        if (item.kind === "sale") saleTxHashes.add(log.transactionHash.toLowerCase());
        const kinds: PointActivity[] = [];
        if (item.kind === "sale") {
          if (needed.has("sale")) kinds.push("sale");
          if (needed.has("sell")) kinds.push("sell");
        } else if (item.kind === "listing" && needed.has("listing")) {
          kinds.push("listing");
        } else if (item.kind === "offer" && needed.has("offer")) {
          kinds.push("offer");
        } else if (item.kind === "collection_offer" && needed.has("collection_offer")) {
          kinds.push("collection_offer");
        }
        if (kinds.length === 0) continue;
        const timestamp = item.timestamp || log.timestamp || 0;
        if (!timestamp) continue;
        for (const kind of kinds) {
          const key = pointEventKey(log.transactionHash, log.logIndex, kind);
          if (collected.has(key)) continue;
          collected.set(key, {
            eventKey: key,
            kind,
            collection: item.collection,
            collectionSlug: slugByAddress.get(item.collection.toLowerCase()) ?? null,
            from: item.from,
            to: item.to,
            tokenId: item.tokenId !== null ? item.tokenId.toString() : null,
            txHash: log.transactionHash,
            blockNumber: log.blockNumber,
            timestamp,
          });
        }
      }
    }

    // Mints and transfers come from the collections themselves.
    if (needTransfers && collections.length > 0) {
      for (const collection of collections) {
        const scope = classifyPointScope(collection, { ariwaAddress });
        const scopeHasTransferRule = activeRules.some(
          (rule) =>
            rule.scope === scope && (rule.activity === "mint" || rule.activity === "transfer"),
        );
        if (!scopeHasTransferRule) continue;
        let logs: RawLog[];
        try {
          logs = await fetchLogs(
            client,
            { ...range, address: collection.address, topics: [TRANSFER_TOPIC] },
            MAX_TRANSFER_PAGES,
          );
        } catch (error) {
          console.warn("[marketplace-points] transfer scan failed", collection.address, error);
          continue;
        }
        for (const event of transferEvents(logs, collection, saleTxHashes, needed, slugByAddress)) {
          if (!collected.has(event.eventKey)) collected.set(event.eventKey, event);
        }
      }
    }

    // ARIWA token trades on the swap pool belong to the ARIWA pool too.
    const needSwap =
      (needed.has("token_buy") || needed.has("token_sell")) && Boolean(SWAP_POOL_ADDRESS);
    if (needSwap && SWAP_POOL_ADDRESS) {
      const assetAddress = (ARIWA_TOKEN_ADDRESS ?? SWAP_POOL_ADDRESS) as Address;
      const swapQueries: Array<{
        eventName: "TokensPurchased" | "TokensSold";
        kind: "token_buy" | "token_sell";
      }> = [
        { eventName: "TokensPurchased", kind: "token_buy" },
        { eventName: "TokensSold", kind: "token_sell" },
      ];
      for (const query of swapQueries) {
        if (!needed.has(query.kind)) continue;
        const topic = encodeEventTopics({
          abi: AriwaSwapPoolABI,
          eventName: query.eventName,
        })[0] as Hex;
        let logs: RawLog[];
        try {
          logs = await fetchLogs(
            client,
            { address: SWAP_POOL_ADDRESS, topics: [topic], fromBlock },
            MAX_POINT_PAGES,
          );
        } catch (error) {
          console.warn("[marketplace-points] swap pool scan failed", query.eventName, error);
          continue;
        }
        for (const log of logs) {
          const timestamp = log.timestamp ?? 0;
          if (!timestamp) continue;
          let actor: Address | null = null;
          try {
            const decoded = decodeEventLog({
              abi: AriwaSwapPoolABI,
              data: log.data,
              topics: log.topics as [Hex, ...Hex[]],
            });
            if (decoded.eventName === "TokensPurchased") {
              actor = (decoded.args as { buyer?: Address }).buyer ?? null;
            } else if (decoded.eventName === "TokensSold") {
              actor = (decoded.args as { seller?: Address }).seller ?? null;
            }
          } catch {
            continue;
          }
          if (!actor) continue;
          const key = pointEventKey(log.transactionHash, log.logIndex, query.kind);
          if (collected.has(key)) continue;
          collected.set(key, {
            eventKey: key,
            kind: query.kind,
            collection: assetAddress,
            scope: "ariwa",
            from: actor,
            to: actor,
            tokenId: null,
            txHash: log.transactionHash,
            blockNumber: log.blockNumber,
            timestamp,
          });
        }
      }
    }

    const optionsForAward = {
      ariwaAddress,
      ariwaSlug: "ariwa",
      now,
    };

    const candidates: AwardCandidate[] = [];
    for (const event of collected.values()) {
      const award = resolvePointAward(event, config.scopes, config.rules, optionsForAward);
      if (!award) continue;
      candidates.push({ event, award });
    }
    // Apply the award interval in chain-time order so one sync pass cannot
    // award the same wallet + pool + activity twice inside the interval.
    candidates.sort(
      (a, b) =>
        a.event.timestamp - b.event.timestamp ||
        a.event.eventKey.localeCompare(b.event.eventKey),
    );

    // Prefer the database function: it takes the same lock as the indexer's
    // batches, so the two writers can never award one interval twice.
    const awarded =
      (await ingestCandidates(supabase, candidates)) ??
      (await insertCandidates(supabase, candidates, activeScopes, maxWindowSeconds));

    await finish(null);
    return {
      lastSyncedAt: now,
      lastError: null,
      skipped: false,
      scanned: collected.size,
      awarded,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Points sync failed";
    await finish(message).catch(() => undefined);
    throw error;
  }
}

/**
 * Atomically claim the public sync slot when the last sync is older than the
 * throttle. Returns false if another request (possibly on another isolate)
 * already claimed it, so concurrent page loads never stack log scans.
 */
export async function claimPublicPointsSync(
  supabase: DbClient,
  nowMs = Date.now(),
): Promise<boolean> {
  const nowIso = new Date(nowMs).toISOString();
  // PostgREST splits `or` filters on dots, so the cutoff drops fractional seconds.
  const cutoffIso = new Date(nowMs - PUBLIC_SYNC_THROTTLE_MS)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  // Keep last_synced_at in the projection: PostgREST resolves `or` filters
  // against the selected columns on an UPDATE.
  const { data, error } = await supabase
    .from(POINT_SYNC_TABLE)
    .update({ last_synced_at: nowIso, updated_at: nowIso })
    .eq("id", 1)
    .or(`last_synced_at.is.null,last_synced_at.lt.${cutoffIso}`)
    .select("id, last_synced_at");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

/** The marketplace indexer feeds the ledger, so page views must not scan logs. */
export function isMarketIndexerEnabled(): boolean {
  return process.env.MARKET_INDEXER_ENABLED === "1";
}

let publicPointsSyncInFlight: Promise<void> | null = null;

/**
 * Run the throttled public points sync away from the request path. Requests
 * return stored balances immediately; fresh awards land on the next poll.
 */
export function triggerPublicPointsSync(supabase: DbClient): Promise<void> {
  if (isMarketIndexerEnabled()) return Promise.resolve();
  if (publicPointsSyncInFlight) return publicPointsSyncInFlight;
  publicPointsSyncInFlight = (async () => {
    try {
      if (!(await claimPublicPointsSync(supabase))) return;
      await syncMarketplacePoints(supabase, { skipThrottle: true });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "object" && error !== null && "message" in error
            ? String((error as { message?: unknown }).message)
            : String(error);
      console.warn("[marketplace-points] background sync failed:", message);
    } finally {
      publicPointsSyncInFlight = null;
    }
  })();
  return publicPointsSyncInFlight;
}

/**
 * Latest awarded event timestamp per wallet + pool + activity, for the recent
 * window that can block a new award. Only candidate wallets are read.
 */
async function loadLatestAwardTimestamps(
  supabase: DbClient,
  scopes: readonly PointScope[],
  wallets: readonly string[],
  cutoff: number,
): Promise<Map<string, number>> {
  const latest = new Map<string, number>();
  if (scopes.length === 0 || wallets.length === 0 || !Number.isFinite(cutoff)) return latest;

  const uniqueWallets = [...new Set(wallets.map((wallet) => wallet.toLowerCase()))];
  const cutoffIso = secondsToIso(Math.max(0, Math.floor(cutoff)));
  const WALLET_CHUNK = 100;
  const PAGE = 1000;

  for (let offset = 0; offset < uniqueWallets.length; offset += WALLET_CHUNK) {
    const chunk = uniqueWallets.slice(offset, offset + WALLET_CHUNK);
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from(POINT_EVENTS_TABLE)
        .select("wallet, scope, activity, event_timestamp")
        .in("scope", scopes)
        .in("wallet", chunk)
        .gte("event_timestamp", cutoffIso)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw error;
      const rows = (data ?? []) as Array<{
        wallet: string;
        scope: string;
        activity: string;
        event_timestamp: string;
      }>;
      for (const row of rows) {
        const timestamp = isoToSeconds(row.event_timestamp);
        if (timestamp === null) continue;
        const key = pointAwardKey(
          row.wallet,
          row.scope as PointScope,
          row.activity as PointActivity,
        );
        const previous = latest.get(key);
        if (previous === undefined || timestamp > previous) latest.set(key, timestamp);
      }
      if (rows.length < PAGE) break;
    }
  }
  return latest;
}

export interface RecentPointEvents {
  events: PointEvent[];
  hasMore: boolean;
}

/** Admin-only page of newest ledger entries. */
export async function loadRecentPointEvents(
  supabase: DbClient,
  limit = 10,
  offset = 0,
): Promise<RecentPointEvents> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit) || 10));
  const safeOffset = Math.max(0, Math.floor(offset) || 0);
  const { data, error } = await supabase
    .from(POINT_EVENTS_TABLE)
    .select("id, event_key, wallet, scope, activity, collection, token_id, points, rule_id, tx_hash, block_number, event_timestamp, created_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(safeOffset, safeOffset + safeLimit);
  if (error) throw error;
  const rows = (data ?? []) as EventRow[];
  return {
    events: rows.slice(0, safeLimit).map(mapEvent),
    hasMore: rows.length > safeLimit,
  };
}
