/**
 * Marketplace activity (sales, listings, offers) and token transfers, decoded
 * from event logs.
 *
 * Logs come from the GIWA explorer's indexed `getLogs` API, which answers any
 * block range in one call, supports topic filters and allows CORS — so the
 * browser reads it directly and no Worker is involved. On a local chain (or if
 * the explorer is down) the same query walks `eth_getLogs` in 10k-block chunks,
 * the GIWA RPC's maximum range.
 */
import {
  decodeEventLog,
  encodeEventTopics,
  pad,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import {
  EXPLORER_URL,
  MARKETPLACE_ADDRESS,
  MARKETPLACE_DEPLOY_BLOCK,
  MARKETPLACE_INDEXER,
} from "./config";
import type { ActivityGroup } from "./activity-groups";
import { salesScanStart } from "./rankings";
import type { ActivityItem } from "./types";

export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" as Hex;
export const SALE_TOPIC = encodeEventTopics({ abi: AriwaMarketplaceABI, eventName: "Sale" })[0] as Hex;
const eventTopic = (eventName: "Listed" | "ListingCancelled" | "OfferMade" | "OfferCancelled") =>
  encodeEventTopics({ abi: AriwaMarketplaceABI, eventName })[0] as Hex;
/** The explorer filters on one event signature per request. */
const GROUP_TOPICS: Record<ActivityGroup, readonly Hex[]> = {
  sale: [SALE_TOPIC],
  listing: [eventTopic("Listed"), eventTopic("ListingCancelled")],
  offer: [eventTopic("OfferMade"), eventTopic("OfferCancelled")],
};
const COLLECTION_OFFER_TOKEN_ID = (1n << 256n) - 1n;
const RPC_CHUNK = 10_000n;
const MAX_EXPLORER_PAGES = 8;
/**
 * Pages (1,000 sales each) a sale scan may read. Far above any realistic
 * window; it only bounds a runaway loop. The scan is oldest first, so hitting
 * it would drop the newest sales, which is why it is not the usual 8.
 */
const MAX_SALE_PAGES = 50;
/** Newest-first pages (50 logs each) the home feed may read before giving up. */
const MAX_FEED_PAGES = 10;
/** Without the explorer, how far back the RPC fallback looks on GIWA. */
const RPC_FALLBACK_LOOKBACK = 100_000n;
/** Explorer v1 returns at most this many logs per getLogs call. */
const EXPLORER_LOG_LIMIT = 1000;
/** Newest events loaded for the collection, item and profile activity tables. */
const MARKET_ACTIVITY_LIMIT = 30;
/** Block span of the first window when walking activity newest-first. */
const ACTIVITY_INITIAL_SPAN = 4_000n;
/** Upper bound on explorer requests for one activity scan. */
const ACTIVITY_MAX_REQUESTS = 24;
/** How long a head-block answer is reused across activity scans. */
const HEAD_CACHE_MS = 5_000;
/** How long a fetched activity feed is reused across calls. */
const FEED_REUSE_MS = 10_000;

const TRANSFER_ABI = [
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { indexed: true, name: "from", type: "address" },
      { indexed: true, name: "to", type: "address" },
      { indexed: true, name: "tokenId", type: "uint256" },
    ],
  },
] as const;

export interface RawLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
  timestamp?: number;
}

export const addressTopic = (address: Address) => pad(address.toLowerCase() as Hex, { size: 32 });
export const uintTopic = (value: bigint) => pad(toHex(value), { size: 32 });

export interface LogQuery {
  address: Address;
  /** Topic filters by position (0 = event signature). */
  topics: (Hex | null)[];
  fromBlock: bigint;
  /** Inclusive upper bound. Omitted scans to the latest block. */
  toBlock?: bigint;
}

interface ExplorerLogsPage {
  logs: RawLog[];
  /** Block to start the next page from, or null when this was the last page. */
  next: bigint | null;
}

/** One page (the explorer returns up to 1,000 matches, oldest first). */
async function explorerLogsPage(
  query: LogQuery,
  fromBlock: bigint,
  signal?: AbortSignal,
): Promise<ExplorerLogsPage> {
  const params = new URLSearchParams({
    module: "logs",
    action: "getLogs",
    address: query.address,
    fromBlock: fromBlock.toString(),
    toBlock: query.toBlock !== undefined ? query.toBlock.toString() : "latest",
  });
  query.topics.forEach((topic, index) => {
    if (topic) params.set(`topic${index}`, topic);
  });
  const ids = query.topics.map((topic, index) => (topic ? index : -1)).filter((index) => index >= 0);
  for (let i = 0; i < ids.length - 1; i++) {
    params.set(`topic${ids[i]}_${ids[i + 1]}_opr`, "and");
  }

  const timeout = AbortSignal.timeout(12_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetch(`${EXPLORER_URL}/api?${params}`, {
    signal: requestSignal,
  });
  if (!response.ok) throw new Error(`Explorer logs ${response.status}`);
  const body = (await response.json()) as {
    status?: string;
    message?: string;
    result?: Array<{
      address: string;
      topics: (string | null)[];
      data: string;
      blockNumber: string;
      logIndex: string;
      transactionHash: string;
      timeStamp: string;
    }> | string;
  };
  // "No logs found" is status 0 too, but with an empty list. Anything without a
  // list is a failure (rate limit, timeout): showing it as "no activity" would lie.
  if (!Array.isArray(body.result)) {
    if (body.message && /no (records|logs) found/i.test(body.message)) return { logs: [], next: null };
    throw new Error(body.message || "Explorer logs unavailable");
  }

  const logs = body.result.map(
    (row): RawLog => ({
      address: row.address as Address,
      topics: row.topics.filter(Boolean) as Hex[],
      data: (row.data || "0x") as Hex,
      blockNumber: BigInt(row.blockNumber),
      logIndex: Number(BigInt(row.logIndex || "0x0")),
      transactionHash: row.transactionHash as Hex,
      timestamp: Number(BigInt(row.timeStamp || "0x0")),
    }),
  );

  // The API returns the oldest 1,000 matches; walk forward when full.
  const last = body.result[body.result.length - 1];
  const next = body.result.length >= 1000 && last ? BigInt(last.blockNumber) : null;
  return { logs, next };
}

export async function explorerLogs(query: LogQuery, maxPages = MAX_EXPLORER_PAGES): Promise<RawLog[]> {
  const out = new Map<string, RawLog>();
  let from = query.fromBlock;

  for (let page = 0; page < maxPages; page++) {
    const { logs, next } = await explorerLogsPage(query, from);
    for (const log of logs) out.set(`${log.transactionHash}:${log.logIndex}`, log);
    // A full page that never leaves one block cannot advance: stop rather than refetch it.
    if (next === null || next <= from) break;
    from = next;
  }

  return [...out.values()];
}

/** localStorage key prefix for block-at-time lookups. */
const BLOCK_TIME_CACHE = "ariwa.market.blockAt.v1.";

/** Block number for an hour-rounded timestamp, if this browser looked it up before. */
function readStoredBlock(timestamp: number): bigint | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(`${BLOCK_TIME_CACHE}${timestamp}`);
    return raw ? BigInt(raw) : undefined;
  } catch {
    return undefined;
  }
}

function storeBlock(timestamp: number, block: bigint): void {
  if (typeof window === "undefined") return;
  try {
    const store = window.localStorage;
    store.setItem(`${BLOCK_TIME_CACHE}${timestamp}`, block.toString());
    // Lookups are tiny but hourly: drop the ones older than two days so the
    // key space stays bounded on long-lived browsers.
    const cutoff = timestamp - 2 * 24 * 60 * 60;
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (!key?.startsWith(BLOCK_TIME_CACHE)) continue;
      const at = Number(key.slice(BLOCK_TIME_CACHE.length));
      if (Number.isFinite(at) && at < cutoff) store.removeItem(key);
    }
  } catch {
    // Quota / private mode: the in-memory map still caches it for this session.
  }
}

/**
 * The block the chain was at (or just before) a timestamp, from the explorer.
 * Results are kept per timestamp: callers round it to the hour, so a session
 * asks once per hour, and the browser remembers each answer forever (a past
 * block never changes), so reloads do not pay the lookup again.
 */
const blockAtTimeCache = new Map<number, Promise<bigint | undefined>>();

export function blockAtTime(timestamp: number): Promise<bigint | undefined> {
  const stored = readStoredBlock(timestamp);
  if (stored !== undefined) return Promise.resolve(stored);

  let lookup = blockAtTimeCache.get(timestamp);
  if (!lookup) {
    const params = new URLSearchParams({
      module: "block",
      action: "getblocknobytime",
      timestamp: String(timestamp),
      closest: "before",
    });
    lookup = fetch(`${EXPLORER_URL}/api?${params}`, { signal: AbortSignal.timeout(6_000) })
      .then(async (response) => {
        if (!response.ok) return undefined;
        const body = (await response.json()) as { result?: { blockNumber?: string } | string };
        const block = typeof body.result === "object" ? body.result?.blockNumber : undefined;
        return block ? BigInt(block) : undefined;
      })
      .catch(() => undefined);
    blockAtTimeCache.set(timestamp, lookup);
    void lookup.then((block) => {
      if (block === undefined) blockAtTimeCache.delete(timestamp);
      else storeBlock(timestamp, block);
    });
  }
  return lookup;
}

/**
 * One page of the explorer's v2 address-logs API. Unlike the v1 `getLogs`
 * action, it answers newest first and paginates, so the home feed can stop
 * after a handful of events instead of walking the marketplace's history.
 */
async function explorerLatestLogs(
  address: Address,
  page?: URLSearchParams,
): Promise<{ logs: RawLog[]; next: URLSearchParams | null }> {
  const params = page ? new URLSearchParams(page) : new URLSearchParams();
  const response = await fetch(`${EXPLORER_URL}/api/v2/addresses/${address}/logs?${params}`, {
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Explorer logs ${response.status}`);
  const body = (await response.json()) as {
    items?: Array<{
      address?: { hash?: string };
      topics?: string[];
      data?: string;
      block_number?: number | string;
      index?: number | string;
      transaction_hash?: string;
      block_timestamp?: string;
    }>;
    next_page_params?: Record<string, string | number> | null;
  };

  const logs = (body.items ?? []).map(
    (row): RawLog => ({
      address: (row.address?.hash ?? address) as Address,
      topics: (row.topics ?? []).filter(Boolean) as Hex[],
      data: (row.data || "0x") as Hex,
      blockNumber: BigInt(row.block_number ?? 0),
      logIndex: Number(row.index ?? 0),
      transactionHash: (row.transaction_hash ?? "0x") as Hex,
      timestamp: row.block_timestamp ? Math.floor(Date.parse(row.block_timestamp) / 1000) : 0,
    }),
  );
  const nextParams = body.next_page_params ?? null;
  const next =
    nextParams && Object.keys(nextParams).length > 0
      ? new URLSearchParams(Object.entries(nextParams).map(([key, value]) => [key, String(value)]))
      : null;
  return { logs, next };
}

async function rpcLogs(client: PublicClient, query: LogQuery, lookback?: bigint): Promise<RawLog[]> {
  const head = await client.getBlockNumber();
  const latest = query.toBlock !== undefined && query.toBlock < head ? query.toBlock : head;
  let from = query.fromBlock;
  if (lookback !== undefined && latest > lookback && latest - lookback > from) from = latest - lookback;

  const logs: RawLog[] = [];
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= latest; start += RPC_CHUNK) {
    const end = start + RPC_CHUNK - 1n > latest ? latest : start + RPC_CHUNK - 1n;
    ranges.push([start, end]);
  }

  // A few chunks at a time keeps the rate-limited public RPC happy.
  for (let i = 0; i < ranges.length; i += 4) {
    const batch = await Promise.all(
      ranges.slice(i, i + 4).map(([fromBlock, toBlock]) =>
        client.request({
          method: "eth_getLogs",
          params: [
            {
              address: query.address,
              topics: query.topics.length ? query.topics : undefined,
              fromBlock: toHex(fromBlock),
              toBlock: toHex(toBlock),
            },
          ],
        }),
      ),
    );
    for (const chunk of batch) {
      for (const log of chunk as Array<{
        address: Address;
        topics: Hex[];
        data: Hex;
        blockNumber: Hex;
        logIndex: Hex;
        transactionHash: Hex;
      }>) {
        logs.push({
          address: log.address,
          topics: log.topics,
          data: log.data,
          blockNumber: BigInt(log.blockNumber),
          logIndex: Number(BigInt(log.logIndex)),
          transactionHash: log.transactionHash,
        });
      }
    }
  }

  // Timestamps: one block read per distinct block (small on a local chain).
  const blocks = [...new Set(logs.map((log) => log.blockNumber))];
  const times = new Map<bigint, number>();
  for (let i = 0; i < blocks.length; i += 10) {
    const fetched = await Promise.all(
      blocks.slice(i, i + 10).map((blockNumber) => client.getBlock({ blockNumber })),
    );
    fetched.forEach((block) => times.set(block.number, Number(block.timestamp)));
  }
  for (const log of logs) log.timestamp = times.get(log.blockNumber) ?? 0;
  return logs;
}

export async function fetchLogs(
  client: PublicClient | undefined,
  query: LogQuery,
  maxPages?: number,
): Promise<RawLog[]> {
  if (MARKETPLACE_INDEXER === "blockscout") {
    try {
      return await explorerLogs(query, maxPages);
    } catch (error) {
      if (!client) throw error;
      console.warn("[marketplace] explorer logs failed, falling back to RPC", error);
      return rpcLogs(client, query, RPC_FALLBACK_LOOKBACK);
    }
  }
  if (!client) return [];
  return rpcLogs(client, query);
}

export function decodeMarketLog(log: RawLog): ActivityItem | null {
  let decoded;
  try {
    decoded = decodeEventLog({ abi: AriwaMarketplaceABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
  } catch {
    return null;
  }
  const base = {
    key: `${log.transactionHash}:${log.logIndex}`,
    txHash: log.transactionHash,
    blockNumber: log.blockNumber,
    logIndex: log.logIndex,
    timestamp: log.timestamp ?? 0,
  };
  const args = decoded.args as Record<string, unknown>;

  switch (decoded.eventName) {
    case "Listed":
      return {
        ...base,
        kind: "listing",
        collection: args.collection as Address,
        tokenId: args.tokenId as bigint,
        listingId: args.listingId as bigint,
        from: args.seller as Address,
        currency: args.currency as Address,
        price: args.price as bigint,
      };
    case "ListingCancelled":
      return {
        ...base,
        kind: "listing_cancelled",
        collection: args.collection as Address,
        tokenId: args.tokenId as bigint,
        listingId: args.listingId as bigint,
        from: args.seller as Address,
      };
    case "OfferMade": {
      const tokenId = args.tokenId as bigint;
      const collectionWide = tokenId === COLLECTION_OFFER_TOKEN_ID;
      return {
        ...base,
        kind: collectionWide ? "collection_offer" : "offer",
        collection: args.collection as Address,
        tokenId: collectionWide ? null : tokenId,
        offerId: args.offerId as bigint,
        from: args.bidder as Address,
        currency: args.currency as Address,
        price: args.price as bigint,
        quantity: Number(args.quantity),
      };
    }
    case "OfferCancelled": {
      const tokenId = args.tokenId as bigint;
      return {
        ...base,
        kind: "offer_cancelled",
        collection: args.collection as Address,
        tokenId: tokenId === COLLECTION_OFFER_TOKEN_ID ? null : tokenId,
        offerId: args.offerId as bigint,
        from: args.bidder as Address,
      };
    }
    case "Sale":
      return {
        ...base,
        kind: "sale",
        collection: args.collection as Address,
        tokenId: args.tokenId as bigint,
        from: args.seller as Address,
        to: args.buyer as Address,
        currency: args.currency as Address,
        price: args.price as bigint,
        listingId: args.listingId as bigint,
        offerId: args.offerId as bigint,
      };
    default:
      return null;
  }
}

const sortNewest = (a: ActivityItem, b: ActivityItem) =>
  a.blockNumber === b.blockNumber ? b.logIndex - a.logIndex : a.blockNumber > b.blockNumber ? -1 : 1;

/** The two kinds the home feed shows. */
const isFeedItem = (item: ActivityItem) => item.kind === "sale" || item.kind === "listing";

export interface ActivityFilter {
  collection?: Address;
  tokenId?: bigint;
  /** Only events where this account is buyer, seller or bidder. */
  account?: Address;
  /** Only this group, however many other events are newer. */
  group?: ActivityGroup;
}

function decodeActivity(logs: RawLog[], filter: ActivityFilter): ActivityItem[] {
  const account = filter.account?.toLowerCase();
  return logs
    .map(decodeMarketLog)
    .filter((item): item is ActivityItem => item !== null)
    .filter(
      (item) =>
        !account ||
        item.from?.toLowerCase() === account ||
        item.to?.toLowerCase() === account,
    );
}

/** Cached head block; concurrent scans share one lookup. */
let headCache: { block: bigint; at: number } | null = null;
let headInflight: Promise<bigint> | null = null;

/** The chain head, from the explorer (falling back to the RPC client). */
function explorerHeadBlock(client: PublicClient | undefined): Promise<bigint> {
  if (headCache && Date.now() - headCache.at < HEAD_CACHE_MS) {
    return Promise.resolve(headCache.block);
  }
  if (!headInflight) {
    headInflight = (async () => {
      try {
        const response = await fetch(`${EXPLORER_URL}/api?module=block&action=eth_block_number`, {
          signal: AbortSignal.timeout(8_000),
        });
        if (response.ok) {
          const body = (await response.json()) as { result?: string | number };
          if (body.result !== undefined && body.result !== null) return BigInt(body.result);
        }
      } catch {
        // Fall through to the RPC client below.
      }
      if (client) return client.getBlockNumber();
      throw new Error("Explorer head block unavailable");
    })()
      .then((block) => {
        headCache = { block, at: Date.now() };
        return block;
      })
      .finally(() => {
        headInflight = null;
      });
  }
  return headInflight;
}

/**
 * Marketplace activity from the explorer, newest first.
 *
 * The v1 getLogs endpoint can only return the oldest 1,000 matches of a range,
 * so scanning forward from the deploy block loses every recent event once a
 * collection has more than a few thousand logs. Busy collections instead walk
 * block windows backwards from the head (shrinking a window at the 1,000-log
 * cap, growing it when sparse) until the table has enough rows. Quiet
 * collections fit their whole history in one full-range request, so that call
 * runs alongside the first recent window and usually finishes first.
 */
async function fetchExplorerActivity(
  client: PublicClient | undefined,
  query: LogQuery,
  filter: ActivityFilter,
): Promise<ActivityItem[]> {
  const floor = query.fromBlock;
  const finish = (logs: RawLog[]) =>
    decodeActivity(logs, filter).sort(sortNewest).slice(0, MARKET_ACTIVITY_LIMIT);

  // Per-item histories almost always fit in one oldest-first page; ask for the
  // whole range once instead of walking backward in many windows.
  if (filter.tokenId !== undefined) {
    const all = await explorerLogsPage({ ...query, fromBlock: floor }, floor);
    if (all.logs.length < EXPLORER_LOG_LIMIT) return finish(all.logs);
  }

  // A collection with fewer than 1,000 lifetime events returns them all in one
  // full-range call. Start it next to the recent window so quiet collections
  // do not have to double their way back to the deploy block.
  const wholeCollection = Boolean(
    filter.collection && filter.tokenId === undefined && !filter.account,
  );
  const controller = wholeCollection ? new AbortController() : null;
  const allPromise = controller
    ? explorerLogsPage(
        { ...query, fromBlock: floor, toBlock: undefined },
        floor,
        controller.signal,
      ).catch(() => null)
    : null;

  let cursor = query.toBlock ?? (await explorerHeadBlock(client));
  let span = ACTIVITY_INITIAL_SPAN;
  let requests = 0;
  const items: ActivityItem[] = [];

  try {
    while (
      cursor >= floor &&
      items.length < MARKET_ACTIVITY_LIMIT &&
      requests < ACTIVITY_MAX_REQUESTS
    ) {
      const from = cursor - span + 1n > floor ? cursor - span + 1n : floor;
      const { logs: pageLogs } = await explorerLogsPage(
        { ...query, fromBlock: from, toBlock: cursor },
        from,
      );
      requests++;

      // A full page may be truncated; narrow towards the newest end and retry.
      if (pageLogs.length >= EXPLORER_LOG_LIMIT && from < cursor) {
        controller?.abort();
        span = (cursor - from + 1n) / 2n;
        if (span < 1n) span = 1n;
        continue;
      }

      items.push(...decodeActivity(pageLogs, filter));

      // The recent window already has enough rows.
      if (items.length >= MARKET_ACTIVITY_LIMIT) break;

      // Too few rows here: a complete (<1,000-log) full-range answer, if one
      // is in flight, has everything in one shot.
      if (allPromise && requests === 1) {
        const all = await allPromise;
        if (all && all.logs.length < EXPLORER_LOG_LIMIT) return finish(all.logs);
        controller?.abort();
      }

      cursor = from - 1n;
      if (pageLogs.length === 0 || pageLogs.length < 100) span *= 2n;
      else if (pageLogs.length > 600) {
        span = span / 2n;
        if (span < 1n) span = 1n;
      }
    }
  } finally {
    controller?.abort();
  }

  return items.sort(sortNewest).slice(0, MARKET_ACTIVITY_LIMIT);
}

/** Marketplace events, newest first. */
export async function fetchMarketActivity(
  client: PublicClient | undefined,
  filter: ActivityFilter,
): Promise<ActivityItem[]> {
  const signatures = filter.group ? GROUP_TOPICS[filter.group] : [null];
  const lists = await Promise.all(signatures.map((signature) => fetchEventActivity(client, filter, signature)));
  return lists.length === 1 ? lists[0] : lists.flat().sort(sortNewest).slice(0, MARKET_ACTIVITY_LIMIT);
}

async function fetchEventActivity(
  client: PublicClient | undefined,
  filter: ActivityFilter,
  signature: Hex | null,
): Promise<ActivityItem[]> {
  if (!MARKETPLACE_ADDRESS) return [];
  const topics: (Hex | null)[] = [signature];
  if (filter.collection) {
    topics.push(addressTopic(filter.collection));
    if (filter.tokenId !== undefined) topics.push(uintTopic(filter.tokenId));
  }
  const query: LogQuery = {
    address: MARKETPLACE_ADDRESS,
    topics: topics.length > 1 || signature ? topics : [],
    fromBlock: MARKETPLACE_DEPLOY_BLOCK,
  };

  if (MARKETPLACE_INDEXER === "blockscout") {
    try {
      return await fetchExplorerActivity(client, query, filter);
    } catch (error) {
      if (!client) throw error;
      console.warn("[marketplace] explorer activity failed, falling back to RPC", error);
      const logs = await rpcLogs(client, query, RPC_FALLBACK_LOOKBACK);
      return decodeActivity(logs, filter).sort(sortNewest).slice(0, MARKET_ACTIVITY_LIMIT);
    }
  }

  if (!client) return [];
  const logs = await rpcLogs(client, query);
  return decodeActivity(logs, filter).sort(sortNewest).slice(0, MARKET_ACTIVITY_LIMIT);
}

/**
 * Sales only, newest first, covering the last `lookbackSeconds` (null: the
 * whole history). This is what the volume columns, change and trend are built
 * from. They used to be derived from every marketplace event, but listings and
 * cancellations outnumber sales ~100 to 1, so that read megabytes over dozens
 * of requests to find a handful of sales. Asking the explorer for the `Sale`
 * event only, from the block the window starts at, is one small request.
 *
 * Concurrent calls for one tier share a single scan: the route warms the 24h
 * query when its chunk loads, and the hook then joins that request instead of
 * starting a second one. A finished scan is reused for a few seconds for the
 * same reason.
 */
const salesInflight = new Map<string, Promise<ActivityItem[]>>();
const salesRecent = new Map<string, { at: number; items: ActivityItem[] }>();
const SALES_REUSE_MS = 10_000;

export function fetchMarketSales(
  client: PublicClient | undefined,
  lookbackSeconds: number | null,
): Promise<ActivityItem[]> {
  const key = String(lookbackSeconds ?? "all");
  const recent = salesRecent.get(key);
  if (recent && Date.now() - recent.at < SALES_REUSE_MS) return Promise.resolve(recent.items);

  let pending = salesInflight.get(key);
  if (!pending) {
    pending = fetchMarketSalesOnce(client, lookbackSeconds)
      .then((items) => {
        salesRecent.set(key, { at: Date.now(), items });
        return items;
      })
      .finally(() => salesInflight.delete(key));
    salesInflight.set(key, pending);
  }
  return pending;
}

async function fetchMarketSalesOnce(
  client: PublicClient | undefined,
  lookbackSeconds: number | null,
): Promise<ActivityItem[]> {
  if (!MARKETPLACE_ADDRESS) return [];

  let fromBlock = MARKETPLACE_DEPLOY_BLOCK;
  if (lookbackSeconds !== null && MARKETPLACE_INDEXER === "blockscout") {
    const start = salesScanStart(Math.floor(Date.now() / 1000), lookbackSeconds);
    // Unknown (explorer hiccup) just means scanning from the deploy block: still Sale-only.
    const block = await blockAtTime(start);
    if (block !== undefined && block > fromBlock) fromBlock = block;
  }

  const logs = await fetchLogs(
    client,
    { address: MARKETPLACE_ADDRESS, topics: [SALE_TOPIC], fromBlock },
    MAX_SALE_PAGES,
  );
  return logs
    .map(decodeMarketLog)
    .filter((item): item is ActivityItem => item !== null && item.kind === "sale")
    .sort(sortNewest);
}

const feedInflight = new Map<number, Promise<ActivityItem[]>>();
const feedRecent = new Map<number, { at: number; items: ActivityItem[] }>();

/**
 * The newest sales and listings for the home "Latest activity" feed. The
 * explorer's newest-first API means it stops at the first page that has
 * `feedSize` of them, normally the very first. Concurrent calls share one
 * scan, and a finished scan is reused briefly so the module warm-up and the
 * query hook do not fetch the same page twice.
 */
export function fetchActivityFeed(
  client: PublicClient | undefined,
  feedSize: number,
): Promise<ActivityItem[]> {
  if (!MARKETPLACE_ADDRESS) return Promise.resolve([]);
  const recent = feedRecent.get(feedSize);
  if (recent && Date.now() - recent.at < FEED_REUSE_MS) return Promise.resolve(recent.items);

  let pending = feedInflight.get(feedSize);
  if (!pending) {
    pending = fetchActivityFeedOnce(client, feedSize)
      .then((items) => {
        feedRecent.set(feedSize, { at: Date.now(), items });
        return items;
      })
      .finally(() => feedInflight.delete(feedSize));
    feedInflight.set(feedSize, pending);
  }
  return pending;
}

async function fetchActivityFeedOnce(
  client: PublicClient | undefined,
  feedSize: number,
): Promise<ActivityItem[]> {
  if (MARKETPLACE_INDEXER === "blockscout") {
    try {
      const items: ActivityItem[] = [];
      let page: URLSearchParams | null = null;
      for (let i = 0; i < MAX_FEED_PAGES && items.length < feedSize; i++) {
        const { logs, next } = await explorerLatestLogs(MARKETPLACE_ADDRESS!, page ?? undefined);
        for (const log of logs) {
          const item = decodeMarketLog(log);
          if (!item || !isFeedItem(item)) continue;
          items.push(item);
          if (items.length >= feedSize) break;
        }
        if (items.length >= feedSize || !next) break;
        page = next;
      }
      return items.sort(sortNewest);
    } catch (error) {
      if (!client) throw error;
      console.warn("[marketplace] activity feed unavailable, falling back to RPC", error);
    }
  }

  // RPC fallback: no newest-first index, so read the range and trim locally.
  const all = await fetchMarketActivity(client, {});
  return all.filter(isFeedItem).slice(0, feedSize);
}

/** ERC-721 transfers (and mints) of one token, newest first. */
export async function fetchTokenTransfers(
  client: PublicClient | undefined,
  collection: Address,
  tokenId: bigint,
): Promise<ActivityItem[]> {
  const logs = await fetchLogs(client, {
    address: collection,
    topics: [TRANSFER_TOPIC, null, null, uintTopic(tokenId)],
    // Transfers predate the marketplace, so read the token's whole history:
    // one call on the explorer; the RPC fallback is bounded by its lookback.
    fromBlock: 0n,
  });

  return logs
    .map((log): ActivityItem | null => {
      try {
        const decoded = decodeEventLog({ abi: TRANSFER_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
        const from = decoded.args.from as Address;
        return {
          key: `${log.transactionHash}:${log.logIndex}`,
          kind: /^0x0{40}$/i.test(from) ? "mint" : "transfer",
          collection,
          tokenId: decoded.args.tokenId as bigint,
          from,
          to: decoded.args.to as Address,
          txHash: log.transactionHash,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          timestamp: log.timestamp ?? 0,
        };
      } catch {
        return null;
      }
    })
    .filter((item): item is ActivityItem => item !== null)
    .sort(sortNewest);
}

/**
 * Merge marketplace activity with token transfers. A sale also emits a
 * Transfer in the same transaction; keep only the sale.
 */
export function mergeActivity(market: ActivityItem[], transfers: ActivityItem[]): ActivityItem[] {
  const saleTxs = new Set(market.filter((item) => item.kind === "sale").map((item) => item.txHash));
  return [...market, ...transfers.filter((item) => !saleTxs.has(item.txHash))].sort(sortNewest);
}

const ZERO_TOPIC = pad("0x00", { size: 32 }) as Hex;

/**
 * Every token id a collection has minted (minus burns), from its Transfer
 * logs. Works for any ERC-721, including ones without totalSupply or
 * enumeration, and ones with non-sequential ids.
 */
export async function fetchMintedTokenIds(client: PublicClient | undefined, collection: Address): Promise<bigint[]> {
  const [mints, burns] = await Promise.all([
    fetchLogs(client, { address: collection, topics: [TRANSFER_TOPIC, ZERO_TOPIC], fromBlock: 0n }),
    fetchLogs(client, { address: collection, topics: [TRANSFER_TOPIC, null, ZERO_TOPIC], fromBlock: 0n }),
  ]);
  const burned = new Set(burns.map((log) => log.topics[3]?.toLowerCase()));
  const ids = new Set<bigint>();
  for (const log of mints) {
    const topic = log.topics[3];
    // ERC-20 Transfers have no 4th topic; skip anything that is not ERC-721.
    if (!topic || burned.has(topic.toLowerCase())) continue;
    ids.add(BigInt(topic));
  }
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface MintedTokenIdsPage {
  ids: bigint[];
  /** Explorer block cursor for the next page, or null when the scan is done. */
  next: bigint | null;
}

/**
 * One page of minted token ids. The collection grid uses this instead of
 * `fetchMintedTokenIds` so the first cards can render after a single explorer
 * call rather than after walking the collection's entire mint history.
 *
 * Burn filtering is left to callers that read the full history; the paged
 * path prioritises first paint for collections with thousands of tokens.
 */
export async function fetchMintedTokenIdsPage(
  client: PublicClient | undefined,
  collection: Address,
  fromBlock: bigint,
): Promise<MintedTokenIdsPage> {
  if (MARKETPLACE_INDEXER !== "blockscout") {
    // Local chains are small; keep the ready full scan instead of paginating.
    return { ids: await fetchMintedTokenIds(client, collection), next: null };
  }

  try {
    const { logs, next } = await explorerLogsPage(
      { address: collection, topics: [TRANSFER_TOPIC, ZERO_TOPIC], fromBlock },
      fromBlock,
    );
    const ids: bigint[] = [];
    for (const log of logs) {
      const topic = log.topics[3];
      // ERC-20 Transfers have no 4th topic; skip anything that is not ERC-721.
      if (topic) ids.push(BigInt(topic));
    }
    // Guard against a page whose last log sits in the cursor's own block (the
    // next fetch would repeat it forever). A block with >1,000 mints is rare
    // enough that stopping there is safer than an endless paging loop.
    return { ids, next: next !== null && next > fromBlock ? next : null };
  } catch (error) {
    if (!client) throw error;
    console.warn("[marketplace] explorer mint logs failed, falling back to RPC", error);
    return { ids: await fetchMintedTokenIds(client, collection), next: null };
  }
}
