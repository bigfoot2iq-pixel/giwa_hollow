"use client";

import { useMemo } from "react";
import { queryOptions, useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address, PublicClient } from "viem";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { ERC721_ABI, ERC721_ENUMERABLE_INTERFACE_ID } from "../abis";
import {
  EXPLORER_URL,
  IPFS_GATEWAY,
  IS_MARKETPLACE_CONFIGURED,
  MARKETPLACE_ADDRESS,
  MARKETPLACE_INDEXER,
  MEDIA_URL,
} from "../config";
import { mediaCandidates } from "@/lib/media/ipfs";
import {
  isRawManifest,
  manifestImage,
  manifestName,
  manifestRank,
  manifestTraits,
  prepareManifest,
  type CollectionManifest,
} from "../manifest";
import { sameAddress } from "../format";
import { decodeDataJson, fillTemplate, parseTokenJson, resolveMediaUrl } from "../metadata";
import { fetchMintedTokenIds, fetchMintedTokenIdsPage, type MintedTokenIdsPage } from "../activity";
import { useCachedValue } from "../persistence";
import {
  STATS_CACHE,
  STATS_CACHE_MAX_AGE_MS,
  cachedStats,
  hydrateStats,
  storeStats,
  type CachedStats,
  type StatsCache,
} from "../stats-cache";
import type { MarketCollection, TokenMeta } from "../types";
import { fromSnapshot, marketFor, pollDirect, pollEvery } from "./snapshot";

const MARKET = MARKETPLACE_ADDRESS as Address;

/** The collection's static trait manifest, if it has one. */
export function useCollectionManifest(collection: MarketCollection | null | undefined) {
  const url = collection?.meta.manifest;
  return useQuery({
    queryKey: ["market", "manifest", url],
    enabled: Boolean(url),
    // A static file either exists or not: fail fast so cards fall back to
    // tokenURI metadata immediately.
    retry: 0,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    queryFn: async (): Promise<CollectionManifest> => {
      const response = await fetch(url!);
      if (!response.ok) throw new Error(`Manifest ${response.status}`);
      // A missing static file can fall through to an app route and come back
      // as an HTML page with status 200.
      if (!response.headers.get("content-type")?.includes("json")) throw new Error("Manifest is not JSON");
      const raw = await response.json();
      if (!isRawManifest(raw)) throw new Error("Manifest is malformed");
      return prepareManifest(raw);
    },
  });
}

/**
 * The collection's static thumbnail for a token, from its `{id}` template.
 * Known without any network request, so a card can start loading its picture
 * before the manifest or token metadata arrive.
 */
export function thumbnailFor(collection: MarketCollection, tokenId: bigint): string | undefined {
  return collection.meta.thumbnail ? resolveMediaUrl(fillTemplate(collection.meta.thumbnail, tokenId)) : undefined;
}

const manifestMetas = new WeakMap<MarketCollection, { manifest: CollectionManifest; byToken: Map<bigint, TokenMeta> }>();

/**
 * Token metadata from the manifest alone (no network), or null without one.
 * Returns one object per token, so memoized cards do not render again for it.
 */
export function manifestTokenMeta(
  collection: MarketCollection,
  manifest: CollectionManifest | undefined,
  tokenId: bigint,
): TokenMeta | null {
  if (!manifest) return null;
  let known = manifestMetas.get(collection);
  if (known?.manifest !== manifest) manifestMetas.set(collection, (known = { manifest, byToken: new Map() }));
  let meta = known.byToken.get(tokenId);
  if (!meta) known.byToken.set(tokenId, (meta = buildManifestMeta(collection, manifest, tokenId)));
  return meta;
}

function buildManifestMeta(collection: MarketCollection, manifest: CollectionManifest, tokenId: bigint): TokenMeta {
  const image = manifestImage(manifest, tokenId);
  return {
    collection: collection.address,
    tokenId,
    name: manifestName(manifest, tokenId) ?? `${collection.meta.name} #${tokenId}`,
    image,
    thumbnail: thumbnailFor(collection, tokenId) ?? image,
    traits: manifestTraits(manifest, tokenId),
    rank: manifestRank(manifest, tokenId),
  };
}

/**
 * In-flight and settled metadata documents by URL. Many collections point
 * whole tiers at one file (Ammora's 48-card first page shares 6), so each
 * document is fetched once per session instead of once per token.
 */
const metadataDocuments = new Map<string, Promise<unknown>>();

/** Mirror first (Cloudflare edge), then the Worker that fills it, then the gateway. */
async function fetchMetadataDocument(url: string): Promise<unknown> {
  let pending = metadataDocuments.get(url);
  if (!pending) {
    pending = (async () => {
      let lastError: unknown = new Error("Metadata unavailable");
      for (const candidate of mediaCandidates(url, MEDIA_URL, IPFS_GATEWAY)) {
        try {
          // A mirror miss is a fast 404; a fill races gateways, so allow longer.
          const timeout = candidate === url ? 15_000 : candidate.startsWith("/") ? 25_000 : 8_000;
          const response = await fetch(candidate, { signal: AbortSignal.timeout(timeout) });
          if (!response.ok) throw new Error(`Metadata ${response.status}`);
          return await response.json();
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError;
    })();
    metadataDocuments.set(url, pending);
    // Let a later render retry a document that failed everywhere.
    pending.catch(() => metadataDocuments.delete(url));
  }
  return pending;
}

async function fetchTokenJson(client: PublicClient, collection: Address, tokenId: bigint) {
  const tokenUri = (await client.readContract({
    address: collection,
    abi: ERC721_ABI,
    functionName: "tokenURI",
    args: [tokenId],
  })) as string;

  if (tokenUri.startsWith("data:application/json")) {
    return { tokenUri, json: decodeDataJson(tokenUri) };
  }
  // ERC-1155-style `{id}` placeholders show up in some ERC-721s too.
  const resolved = resolveMediaUrl(
    tokenUri.replace("{id}", tokenId.toString(16).padStart(64, "0")),
  );
  if (!resolved || resolved.startsWith("data:")) return { tokenUri, json: null };
  return { tokenUri, json: await fetchMetadataDocument(resolved) };
}

/**
 * Full token metadata. Manifest collections answer instantly from the static
 * file; everything else reads `tokenURI` and fetches the JSON (cached for the
 * session: token metadata rarely changes).
 */
export function useTokenMeta(
  collection: MarketCollection | null | undefined,
  tokenId: bigint | undefined,
  manifest?: CollectionManifest,
  /** The manifest could not be loaded: read tokenURI instead. */
  manifestFailed = false,
) {
  const client = usePublicClient();
  const fromManifest = collection && tokenId !== undefined ? manifestTokenMeta(collection, manifest, tokenId) : null;
  const needsFetch = Boolean(
    collection && tokenId !== undefined && (!collection.meta.manifest || manifestFailed),
  );

  const query = useQuery({
    queryKey: ["market", "token-meta", collection?.address.toLowerCase(), tokenId?.toString()],
    enabled: needsFetch && Boolean(client),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: 1,
    // Right after a mint the RPC node or the IPFS gateway can still be behind:
    // try a few more times instead of keeping an NFT without its picture.
    refetchInterval: ({ state }) => (state.data && !state.data.tokenUri && state.dataUpdateCount < 5 ? 4_000 : false),
    queryFn: async (): Promise<TokenMeta> => {
      const c = collection!;
      const id = tokenId!;
      try {
        const { tokenUri, json } = await fetchTokenJson(client!, c.address, id);
        const parsed = parseTokenJson(json);
        return {
          collection: c.address,
          tokenId: id,
          name: parsed.name ?? `${c.meta.name} #${id}`,
          description: parsed.description,
          image: parsed.image,
          thumbnail: thumbnailFor(c, id) ?? parsed.image,
          animationUrl: parsed.animationUrl,
          externalUrl: parsed.externalUrl,
          traits: parsed.traits,
          tokenUri,
        };
      } catch {
        return {
          collection: c.address,
          tokenId: id,
          name: `${c.meta.name} #${id}`,
          thumbnail: thumbnailFor(c, id),
          traits: [],
        };
      }
    },
  });

  return {
    meta: fromManifest ?? query.data ?? null,
    isLoading: needsFetch ? query.isLoading : Boolean(collection?.meta.manifest) && !manifest && !manifestFailed,
  };
}

/** Current owner of a token (null if burned / nonexistent). */
export function useTokenOwner(collection: Address | undefined, tokenId: bigint | undefined) {
  const client = usePublicClient();
  return useQuery({
    queryKey: ["market", "owner", collection?.toLowerCase(), tokenId?.toString()],
    enabled: Boolean(client && collection) && tokenId !== undefined,
    refetchInterval: pollDirect(20_000),
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    queryFn: async () => {
      try {
        return (await client!.readContract({
          address: collection!,
          abi: ERC721_ABI,
          functionName: "ownerOf",
          args: [tokenId!],
        })) as Address;
      } catch {
        return null;
      }
    },
  });
}

const TOKEN_ID_BATCH = 500;
const MAX_TOKEN_IDS = 10_000;

type TokenIdCursor =
  | { kind: "initial" }
  | { kind: "logs"; fromBlock: bigint }
  | { kind: "enumerable"; start: number; capped: number };

interface TokenIdPage {
  ids: bigint[];
  next: TokenIdCursor | null;
  /** Known collection size once the source has answered it. */
  total?: number;
}

async function readTokenIdSource(
  client: PublicClient,
  collection: MarketCollection,
): Promise<{ supply: number; enumerable: boolean }> {
  const [supplyResult, enumerableResult] = await client.multicall({
    allowFailure: true,
    contracts: [
      { address: collection.address, abi: ERC721_ABI, functionName: "totalSupply" },
      {
        address: collection.address,
        abi: ERC721_ABI,
        functionName: "supportsInterface",
        args: [ERC721_ENUMERABLE_INTERFACE_ID],
      },
    ],
  });
  const supply =
    supplyResult.status === "success"
      ? Number(supplyResult.result as bigint)
      : collection.meta.supply ?? 0;
  return {
    supply: Math.min(supply, MAX_TOKEN_IDS),
    enumerable: enumerableResult.status === "success" && enumerableResult.result === true,
  };
}

async function tokenByIndexPage(
  client: PublicClient,
  collection: Address,
  start: number,
  capped: number,
): Promise<TokenIdPage> {
  const count = Math.max(0, Math.min(TOKEN_ID_BATCH, capped - start));
  if (count === 0) return { ids: [], next: null, total: capped };
  const batch = await client.multicall({
    allowFailure: true,
    contracts: Array.from({ length: count }, (_, i) => ({
      address: collection,
      abi: ERC721_ABI,
      functionName: "tokenByIndex" as const,
      args: [BigInt(start + i)] as const,
    })),
  });
  const ids = batch.filter((row) => row.status === "success").map((row) => row.result as bigint);
  const nextStart = start + TOKEN_ID_BATCH;
  return {
    ids,
    next: nextStart < capped ? { kind: "enumerable", start: nextStart, capped } : null,
    total: capped,
  };
}

function sequentialTokenPage(startTokenId: number, capped: number): TokenIdPage {
  return {
    ids: Array.from({ length: capped }, (_, i) => BigInt(startTokenId + i)),
    next: null,
    total: capped,
  };
}

async function probeSequentialTokenPage(
  client: PublicClient,
  collection: Address,
  capped: number,
): Promise<TokenIdPage> {
  // No declared start: probe whether ids begin at 0 or 1.
  const probe = await client.multicall({
    allowFailure: true,
    contracts: [0n, 1n].map((id) => ({
      address: collection,
      abi: ERC721_ABI,
      functionName: "ownerOf" as const,
      args: [id] as const,
    })),
  });
  const first = probe[0].status === "success" ? 0 : 1;
  return sequentialTokenPage(first, capped);
}

function toLogsPage(page: MintedTokenIdsPage, total?: number): TokenIdPage {
  return {
    ids: page.ids,
    next: page.next !== null ? { kind: "logs", fromBlock: page.next } : null,
    total,
  };
}

async function mintedTokenPage(
  client: PublicClient,
  collection: Address,
  fromBlock: bigint,
  total?: number,
): Promise<TokenIdPage> {
  return toLogsPage(await fetchMintedTokenIdsPage(client, collection, fromBlock), total);
}

async function fetchTokenIdPage(
  client: PublicClient,
  collection: MarketCollection,
  manifest: CollectionManifest | undefined,
  cursor: TokenIdCursor,
): Promise<TokenIdPage> {
  if (manifest) {
    return {
      ids: Array.from({ length: manifest.count }, (_, i) => BigInt(manifest.startId + i)),
      next: null,
      total: manifest.count,
    };
  }

  if (cursor.kind === "logs") {
    return mintedTokenPage(client, collection.address, cursor.fromBlock);
  }
  if (cursor.kind === "enumerable") {
    return tokenByIndexPage(client, collection.address, cursor.start, cursor.capped);
  }

  // Without a declared start id, a collection usually ends up on the mint-log
  // scan (one explorer call of 1.5-2.5 s). Start its first page alongside the
  // supply/enumerable probe instead of after it; an enumerable contract just
  // ignores the result.
  const firstLogs =
    collection.meta.startTokenId === undefined
      ? fetchMintedTokenIdsPage(client, collection.address, 0n)
      : null;
  firstLogs?.catch(() => undefined);

  const { supply, enumerable } = await readTokenIdSource(client, collection);
  if (collection.meta.startTokenId !== undefined && supply > 0) {
    return sequentialTokenPage(collection.meta.startTokenId, supply);
  }
  if (enumerable && supply > 0) {
    return tokenByIndexPage(client, collection.address, 0, supply);
  }

  const total = supply > 0 ? supply : undefined;
  const page = firstLogs
    ? toLogsPage(await firstLogs, total)
    : await mintedTokenPage(client, collection.address, 0n, total);
  // A declared supply with no mint logs is likely a sequential range from
  // 0/1: probe once so the grid is not left empty.
  if (page.ids.length === 0 && page.next === null && supply > 0) {
    return probeSequentialTokenPage(client, collection.address, supply);
  }
  return page;
}

/**
 * Token ids of a collection, paged so a huge collection can paint its first
 * rows after one explorer request instead of after the whole mint history.
 *
 * Manifest collections list their range and sequential contracts resolve
 * immediately; enumerable contracts read `tokenByIndex` in batches; everything
 * else walks mint logs a page at a time. More pages are fetched only when the
 * grid actually needs them.
 */
export function useCollectionTokenIds(
  collection: MarketCollection | null | undefined,
  manifest: CollectionManifest | undefined,
  manifestFailed = false,
  options: { enabled?: boolean } = {},
) {
  const client = usePublicClient();
  const query = useInfiniteQuery({
    queryKey: ["market", "token-ids", collection?.address.toLowerCase(), manifest?.count],
    enabled:
      (options.enabled ?? true) &&
      Boolean(client && collection) &&
      (!collection?.meta.manifest || Boolean(manifest) || manifestFailed),
    initialPageParam: { kind: "initial" } as TokenIdCursor,
    staleTime: 5 * 60_000,
    queryFn: ({ pageParam }) => fetchTokenIdPage(client!, collection!, manifest, pageParam),
    getNextPageParam: (last) => last.next ?? undefined,
  });

  const ids = useMemo(() => {
    const pages = query.data?.pages;
    if (!pages) return undefined;
    const seen = new Set<string>();
    const out: bigint[] = [];
    for (const page of pages) {
      for (const id of page.ids) {
        const key = id.toString();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(id);
      }
    }
    out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return out;
  }, [query.data]);

  const declaredTotal = manifest?.count ?? collection?.meta.supply;
  const total =
    query.data?.pages[0]?.total ??
    (declaredTotal && declaredTotal > 0 ? declaredTotal : undefined);

  return {
    data: ids,
    total,
    isPending: query.isPending,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isFetchingMore: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    isError: query.isError,
    hasMore: query.hasNextPage,
    loadMore: query.fetchNextPage,
  };
}


/**
 * Ids for a non-enumerable collection with a known supply: mint logs when
 * they agree with the supply (handles non-sequential ids), otherwise a
 * sequential range from startTokenId (probing 0 vs 1).
 */
async function sequentialOrMinted(client: PublicClient, c: MarketCollection, capped: number): Promise<bigint[]> {
  // A declared start id means sequential ids: skip the mint-log scan, which
  // walks the explorer and can take several seconds.
  if (c.meta.startTokenId !== undefined) {
    return Array.from({ length: capped }, (_, i) => BigInt(c.meta.startTokenId! + i));
  }
  try {
    const minted = await fetchMintedTokenIds(client, c.address);
    if (minted.length > 0 && minted.length >= Math.min(capped, 8_000)) return minted.slice(0, 10_000);
  } catch {
    // fall through to the sequential guess
  }
  // No declared start: probe whether ids begin at 0 or 1.
  const probe = await client.multicall({
    allowFailure: true,
    contracts: [0n, 1n].map((id) => ({
      address: c.address,
      abi: ERC721_ABI,
      functionName: "ownerOf" as const,
      args: [id] as const,
    })),
  });
  const first = probe[0].status === "success" ? 0 : 1;
  return Array.from({ length: capped }, (_, i) => BigInt(first + i));
}

interface ExplorerNft {
  id?: string;
  token?: { address_hash?: string };
  token_type?: string;
}

async function explorerOwned(owner: Address, collections: Address[]): Promise<Map<string, bigint[]>> {
  const wanted = new Set(collections.map((c) => c.toLowerCase()));
  const result = new Map<string, bigint[]>();
  let cursor: Record<string, string | number> | null = null;
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({ type: "ERC-721" });
    if (cursor) for (const [k, v] of Object.entries(cursor)) params.set(k, String(v));
    const response = await fetch(`${EXPLORER_URL}/api/v2/addresses/${owner}/nft?${params}`, {
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 404) break;
    if (!response.ok) throw new Error(`Explorer ${response.status}`);
    const body = (await response.json()) as {
      items?: ExplorerNft[];
      next_page_params?: Record<string, string | number> | null;
    };
    for (const item of body.items ?? []) {
      const address = item.token?.address_hash?.toLowerCase();
      if (!address || !wanted.has(address) || item.id === undefined) continue;
      const list = result.get(address) ?? [];
      list.push(BigInt(item.id));
      result.set(address, list);
    }
    if (!body.next_page_params || !(body.items ?? []).length) break;
    cursor = body.next_page_params;
  }
  return result;
}

async function rpcOwned(
  client: PublicClient,
  owner: Address,
  collection: MarketCollection,
): Promise<bigint[]> {
  const [balanceResult, enumerable, supplyResult] = await client.multicall({
    allowFailure: true,
    contracts: [
      { address: collection.address, abi: ERC721_ABI, functionName: "balanceOf", args: [owner] },
      {
        address: collection.address,
        abi: ERC721_ABI,
        functionName: "supportsInterface",
        args: [ERC721_ENUMERABLE_INTERFACE_ID],
      },
      { address: collection.address, abi: ERC721_ABI, functionName: "totalSupply" },
    ],
  });
  const balance = balanceResult.status === "success" ? Number(balanceResult.result as bigint) : 0;
  if (balance === 0) return [];

  if (enumerable.status === "success" && enumerable.result === true) {
    const rows = await client.multicall({
      allowFailure: true,
      contracts: Array.from({ length: Math.min(balance, 500) }, (_, i) => ({
        address: collection.address,
        abi: ERC721_ABI,
        functionName: "tokenOfOwnerByIndex" as const,
        args: [owner, BigInt(i)] as const,
      })),
    });
    return rows.filter((r) => r.status === "success").map((r) => r.result as bigint);
  }

  // Non-enumerable: scan ownerOf across the collection's ids.
  const supply = supplyResult.status === "success" ? Number(supplyResult.result as bigint) : collection.meta.supply ?? 0;
  const candidates =
    supply > 0
      ? await sequentialOrMinted(client, collection, Math.min(supply, 10_000))
      : await fetchMintedTokenIds(client, collection.address).catch(() => [] as bigint[]);
  const found: bigint[] = [];
  for (let from = 0; from < candidates.length && found.length < balance; from += 500) {
    const ids = candidates.slice(from, from + 500);
    const rows = await client.multicall({
      allowFailure: true,
      contracts: ids.map((id) => ({
        address: collection.address,
        abi: ERC721_ABI,
        functionName: "ownerOf" as const,
        args: [id] as const,
      })),
    });
    rows.forEach((row, i) => {
      if (row.status === "success" && (row.result as string).toLowerCase() === owner.toLowerCase()) {
        found.push(ids[i]);
      }
    });
  }
  return found;
}

/** Tokens an account holds across the marketplace's collections. */
export function useOwnedTokens(
  owner: Address | undefined,
  collections: MarketCollection[] | undefined,
  options: { enabled?: boolean } = {},
) {
  const client = usePublicClient();
  const key = (collections ?? []).map((c) => c.address.toLowerCase()).join(",");
  return useQuery({
    queryKey: ["market", "owned", owner?.toLowerCase(), key],
    enabled: (options.enabled ?? true) && Boolean(client && owner && collections?.length),
    refetchInterval: pollDirect(30_000),
    staleTime: 10_000,
    queryFn: async (): Promise<{ collection: MarketCollection; tokenId: bigint }[]> => {
      const list = collections!;
      let byCollection: Map<string, bigint[]> | null = null;
      if (MARKETPLACE_INDEXER === "blockscout") {
        try {
          byCollection = await explorerOwned(owner!, list.map((c) => c.address));
        } catch (error) {
          console.warn("[marketplace] explorer holdings failed, using RPC", error);
        }
      }
      const idsByCollection = byCollection
        ? list.map((collection) => byCollection!.get(collection.address.toLowerCase()) ?? [])
        : await Promise.all(list.map((collection) => rpcOwned(client!, owner!, collection)));
      const out: { collection: MarketCollection; tokenId: bigint }[] = [];
      list.forEach((collection, index) => {
        const ids = idsByCollection[index];
        ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        for (const tokenId of ids) out.push({ collection, tokenId });
      });
      return out;
    },
  });
}

export interface CollectionStats {
  sales: number;
  volumeByCurrency: Map<string, bigint>;
  supply?: number;
  owners?: number;
}

/** React Query cannot compare a Map, so it would report every poll as a change. */
function sameStats(a: CollectionStats, b: CollectionStats): boolean {
  return (
    a.sales === b.sales &&
    a.supply === b.supply &&
    a.owners === b.owners &&
    a.volumeByCurrency.size === b.volumeByCurrency.size &&
    [...a.volumeByCurrency].every(([currency, amount]) => b.volumeByCurrency.get(currency) === amount)
  );
}

export function collectionStatsQuery(
  client: PublicClient | undefined,
  collection: MarketCollection | null | undefined,
  currencies: Address[],
  placeholder?: CachedStats,
) {
  return queryOptions({
    queryKey: ["market", "stats", collection?.address.toLowerCase(), currencies.join(",")],
    enabled: IS_MARKETPLACE_CONFIGURED && Boolean(client && collection) && currencies.length > 0,
    refetchInterval: pollEvery(30_000, 30_000),
    staleTime: 15_000,
    structuralSharing: (previous, next) =>
      previous && sameStats(previous as CollectionStats, next as CollectionStats) ? previous : next,
    placeholderData: placeholder ? hydrateStats(placeholder) : undefined,
    queryFn: async (): Promise<CollectionStats> => {
      const c = collection!;
      const stats = await fromSnapshot(
        async () => {
          const row = (await marketFor(c.address))?.collections.find((s) => sameAddress(s.address as Address, c.address));
          if (!row) return undefined;
          return {
            sales: row.sales,
            volumeByCurrency: new Map(
              currencies.map((currency) => [currency.toLowerCase(), BigInt(row.volume[currency.toLowerCase()] ?? "0")]),
            ),
            supply: row.supply ?? c.meta.supply,
            owners: row.owners,
          };
        },
        () => readCollectionStats(client!, c, currencies),
      );
      storeStats(c.address, stats);
      return stats;
    },
  });
}

async function readCollectionStats(
  client: PublicClient,
  c: MarketCollection,
  currencies: Address[],
): Promise<CollectionStats> {
  const explorerDetails = async (): Promise<{ owners?: number; supply?: number }> => {
    if (MARKETPLACE_INDEXER !== "blockscout") return {};
    try {
      const response = await fetch(`${EXPLORER_URL}/api/v2/tokens/${c.address}`, {
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) return {};
      const body = (await response.json()) as { holders_count?: string; total_supply?: string };
      return {
        owners: body.holders_count ? Number(body.holders_count) : undefined,
        supply: body.total_supply ? Number(body.total_supply) : undefined,
      };
    } catch {
      return {};
    }
  };

  const [results, explorer] = await Promise.all([
    client.multicall({
      allowFailure: true,
      // Mixed ABIs in one batch; results are narrowed by position below.
      contracts: [
        { address: MARKET, abi: AriwaMarketplaceABI, functionName: "salesCount", args: [c.address] },
        { address: c.address, abi: ERC721_ABI, functionName: "totalSupply" },
        ...currencies.map((currency) => ({
          address: MARKET,
          abi: AriwaMarketplaceABI,
          functionName: "volume" as const,
          args: [c.address, currency] as const,
        })),
      ] as never,
    }) as Promise<{ status: "success" | "failure"; result?: unknown }[]>,
    explorerDetails(),
  ]);
  const volumeByCurrency = new Map<string, bigint>();
  currencies.forEach((currency, i) => {
    const r = results[2 + i];
    volumeByCurrency.set(currency.toLowerCase(), r.status === "success" ? (r.result as bigint) : 0n);
  });

  return {
    sales: results[0].status === "success" ? Number(results[0].result as bigint) : 0,
    volumeByCurrency,
    supply:
      results[1].status === "success"
        ? Number(results[1].result as bigint)
        : explorer.supply ?? c.meta.supply,
    owners: explorer.owners,
  };
}

/** On-chain volume/sales plus supply and owner counts. */
export function useCollectionStats(collection: MarketCollection | null | undefined, currencies: Address[]) {
  const client = usePublicClient();
  const cached = useCachedValue<StatsCache>(STATS_CACHE, STATS_CACHE_MAX_AGE_MS);
  return useQuery(
    collectionStatsQuery(client, collection, currencies, cachedStats(cached?.data, collection?.address)),
  );
}

/** Stats for several collections at once; shares the cache with useCollectionStats. */
export function useCollectionsStats(collections: MarketCollection[], currencies: Address[]) {
  const client = usePublicClient();
  const cached = useCachedValue<StatsCache>(STATS_CACHE, STATS_CACHE_MAX_AGE_MS);
  return useQueries({
    queries: collections.map((c) =>
      collectionStatsQuery(client, c, currencies, cachedStats(cached?.data, c.address)),
    ),
  });
}
