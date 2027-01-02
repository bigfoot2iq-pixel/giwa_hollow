"use client";

import { useEffect, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { zeroAddress, type Address, type Hex } from "viem";
import { contracts, giwaSepolia } from "@/lib/contracts/config";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { formatAmount } from "@/lib/marketplace/format";
import { EXPLORER_URL } from "@/lib/marketplace/config";
import type { MarketCollection } from "@/lib/marketplace/types";
import type { LaunchpadDrop } from "./drops";
import { dropState, type DropPhase, type LaunchInfo } from "./schedule";

/** Collections are paid in ETH or ARIWA, both with 18 decimals. */
export const PAYMENT_DECIMALS = 18;
export const ARIWA_TOKEN = contracts.ariwaToken.address;

export const paymentSymbol = (token: Address): string => (token === zeroAddress ? "ETH" : "ARIWA");
/** What is really charged or paid out, so not rounded like the marketplace's price tags. */
export const priceLabel = (value: bigint, token: Address): string =>
  value === 0n ? "Free" : `${formatAmount(value, PAYMENT_DECIMALS, { compact: false })} ${paymentSymbol(token)}`;

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error || "Could not reach the launchpad.");
  return body as T;
}

export function useDrops() {
  return useQuery({
    queryKey: ["launchpad", "collections"],
    queryFn: () => getJson<{ collections: LaunchpadDrop[] }>("/api/launchpad/collections").then((body) => body.collections),
    staleTime: 30_000,
    // Someone waiting for a mint sees it open without reloading.
    refetchInterval: 30_000,
  });
}

/** A deployed collection in the shape the marketplace's token hooks read. */
export function dropCollection(drop: LaunchpadDrop): MarketCollection {
  return {
    address: drop.contract_address!,
    enabled: true,
    royaltyBps: 0,
    royaltyReceiver: zeroAddress,
    addedAt: 0,
    slug: drop.slug,
    meta: { name: drop.name, slug: drop.slug, image: drop.image_url, startTokenId: 1 },
  };
}

/** How often a collection's page asks again: often while it mints, seldom otherwise. */
const LIVE_REFRESH = { info: 6_000, activity: 20_000 };
const IDLE_REFRESH = 60_000;

const isMinting = (info: LaunchInfo | undefined): boolean =>
  Boolean(info) && dropState(info!, Math.floor(Date.now() / 1000)).status === "live";

/** Supply, price and schedule, straight from the collection's contract. */
export function useLaunchInfo(address: Address | null | undefined, live = false) {
  const query = useReadContract({
    address: address ?? undefined,
    chainId: giwaSepolia.id,
    abi: LaunchpadCollectionABI,
    functionName: "launchInfo",
    query: {
      enabled: Boolean(address),
      refetchInterval: live ? (query) => (isMinting(query.state.data as LaunchInfo | undefined) ? LIVE_REFRESH.info : IDLE_REFRESH) : false,
    },
  });
  return { ...query, data: query.data as LaunchInfo | undefined };
}

export interface TokenTransfer {
  /** The zero address for a mint. */
  from: Address;
  to: Address;
  tokenId: bigint;
  hash: Hex;
  logIndex: number;
  /** Unix seconds. */
  timestamp: number;
}

export interface TokenHolder {
  address: Address;
  count: number;
}

interface ExplorerPage<T> {
  items?: T[];
  next_page_params?: unknown;
}

interface ExplorerTransfer {
  from?: { hash?: string };
  to?: { hash?: string };
  timestamp?: string;
  transaction_hash?: string;
  log_index?: number;
  token?: { holders_count?: string | null };
  total?: { token_id?: string | null };
}

interface ExplorerHolder {
  address?: { hash?: string };
  value?: string;
}

async function explorerPage<T>(address: Address, list: "transfers" | "holders"): Promise<ExplorerPage<T>> {
  const response = await fetch(`${EXPLORER_URL}/api/v2/tokens/${address}/${list}`, { signal: AbortSignal.timeout(12_000) });
  // Not indexed yet: a new contract without a mint.
  if (response.status === 404) return {};
  if (!response.ok) throw new Error(`Explorer ${response.status}`);
  return (await response.json()) as ExplorerPage<T>;
}

/** The latest transfers and the largest holders, one explorer page of each. */
export function useDropActivity(address: Address | null | undefined, info: LaunchInfo | undefined) {
  return useQuery({
    // "readContract" keys refresh after the visitor's own transactions.
    queryKey: ["readContract", "launchpad-activity", address],
    enabled: Boolean(address),
    refetchInterval: () => (isMinting(info) ? LIVE_REFRESH.activity : IDLE_REFRESH),
    queryFn: async () => {
      const [transferPage, holderPage] = await Promise.all([
        explorerPage<ExplorerTransfer>(address!, "transfers"),
        // The rest of the page works without the holder list.
        explorerPage<ExplorerHolder>(address!, "holders").catch(() => undefined),
      ]);
      const items = transferPage.items ?? [];
      const transfers = items.flatMap((item): TokenTransfer[] => {
        const tokenId = item.total?.token_id;
        if (!item.from?.hash || !item.to?.hash || !item.transaction_hash || !item.timestamp || !tokenId) return [];
        return [{
          from: item.from.hash as Address,
          to: item.to.hash as Address,
          tokenId: BigInt(tokenId),
          hash: item.transaction_hash as Hex,
          logIndex: item.log_index ?? 0,
          timestamp: Math.floor(Date.parse(item.timestamp) / 1000),
        }];
      });
      const holders = holderPage && (holderPage.items ?? []).flatMap((item): TokenHolder[] =>
        item.address?.hash ? [{ address: item.address.hash as Address, count: Number(item.value ?? 0) }] : [],
      );
      // The explorer's cached `holders_count` can be wrong during a mint, so
      // it only stands in when the holder list is missing or incomplete.
      const complete = holders?.length && !holderPage?.next_page_params;
      const owners = complete ? holders.length : Number(items[0]?.token?.holders_count ?? NaN);
      return { transfers, holders, owners: Number.isFinite(owners) ? owners : undefined };
    },
  });
}

export interface AllowlistEntry {
  listed: boolean;
  proof: Hex[];
}

/** The wallet's place on each gated phase's list, in the order of `phases`. */
export function useAllowlist(phases: DropPhase[], wallet: Address | undefined) {
  return useQueries({
    queries: phases.map((phase) => ({
      queryKey: ["launchpad", "allowlist", phase.merkleRoot, wallet],
      queryFn: () => getJson<AllowlistEntry>(`/api/launchpad/allowlist?root=${phase.merkleRoot}&wallet=${wallet}`),
      enabled: Boolean(wallet) && BigInt(phase.merkleRoot) !== 0n,
      staleTime: 5 * 60_000,
    })),
  });
}

/** Unix seconds, ticking. */
export function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function countdown(seconds: number): string {
  const left = Math.max(0, seconds);
  const days = Math.floor(left / 86_400);
  const [h, m, s] = [Math.floor((left % 86_400) / 3600), Math.floor((left % 3600) / 60), left % 60].map((n) => String(n).padStart(2, "0"));
  return days ? `${days}d ${h}h ${m}m` : `${h}:${m}:${s}`;
}
