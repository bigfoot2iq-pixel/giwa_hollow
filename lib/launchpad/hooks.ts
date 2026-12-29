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
import type { DropPhase, LaunchInfo } from "./schedule";

/** Collections are paid in ETH or ARIWA, both with 18 decimals. */
export const PAYMENT_DECIMALS = 18;
export const ARIWA_TOKEN = contracts.ariwaToken.address;

export const paymentSymbol = (token: Address): string => (token === zeroAddress ? "ETH" : "ARIWA");
export const priceLabel = (value: bigint, token: Address): string =>
  value === 0n ? "Free" : `${formatAmount(value, PAYMENT_DECIMALS)} ${paymentSymbol(token)}`;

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

/** Supply, price and schedule, straight from the collection's contract. */
export function useLaunchInfo(address: Address | null | undefined, refetchInterval: number | false = false) {
  const query = useReadContract({
    address: address ?? undefined,
    chainId: giwaSepolia.id,
    abi: LaunchpadCollectionABI,
    functionName: "launchInfo",
    query: { enabled: Boolean(address), refetchInterval },
  });
  return { ...query, data: query.data as LaunchInfo | undefined };
}

export interface MintEvent {
  minter: Address;
  hash: Hex;
  quantity: number;
  /** Unix seconds. */
  timestamp: number;
}

interface ExplorerTransfer {
  from?: { hash?: string };
  to?: { hash?: string };
  timestamp?: string;
  transaction_hash?: string;
  token?: { holders_count?: string | null };
}

/**
 * Counts the explorer's holder list, because its cached `holders_count` can be
 * wrong during a mint. Undefined when the list is longer than one page.
 */
async function fetchHolders(address: Address): Promise<number | undefined> {
  try {
    const response = await fetch(`${EXPLORER_URL}/api/v2/tokens/${address}/holders`, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return undefined;
    const page = (await response.json()) as { items?: unknown[]; next_page_params?: unknown };
    return page.items && !page.next_page_params ? page.items.length : undefined;
  } catch {
    return undefined;
  }
}

/** Recent mints and the owner count, from one page of the explorer's transfers. */
export function useDropActivity(address: Address | null | undefined) {
  return useQuery({
    // "readContract" keys refresh after the visitor's own transactions.
    queryKey: ["readContract", "launchpad-activity", address],
    enabled: Boolean(address),
    refetchInterval: 20_000,
    queryFn: async () => {
      const [response, holders] = await Promise.all([
        fetch(`${EXPLORER_URL}/api/v2/tokens/${address}/transfers`, { signal: AbortSignal.timeout(12_000) }),
        fetchHolders(address!),
      ]);
      // Not indexed yet: a new contract without a mint.
      if (response.status === 404) return { mints: [], owners: undefined };
      if (!response.ok) throw new Error(`Explorer ${response.status}`);
      const items = ((await response.json()) as { items?: ExplorerTransfer[] }).items ?? [];
      const mints = new Map<string, MintEvent>();
      for (const item of items) {
        if (item.from?.hash !== zeroAddress || !item.to?.hash || !item.transaction_hash || !item.timestamp) continue;
        const key = `${item.transaction_hash}-${item.to.hash}`;
        const mint = mints.get(key);
        if (mint) mint.quantity += 1;
        else {
          mints.set(key, {
            minter: item.to.hash as Address,
            hash: item.transaction_hash as Hex,
            quantity: 1,
            timestamp: Math.floor(Date.parse(item.timestamp) / 1000),
          });
        }
      }
      const owners = holders ?? Number(items[0]?.token?.holders_count ?? NaN);
      return { mints: [...mints.values()], owners: Number.isFinite(owners) ? owners : undefined };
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
