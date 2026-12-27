"use client";

import { useEffect, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { zeroAddress, type Address, type Hex } from "viem";
import { contracts, giwaSepolia } from "@/lib/contracts/config";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { formatAmount } from "@/lib/marketplace/format";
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
  });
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
