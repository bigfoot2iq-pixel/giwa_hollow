"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBytecode, useReadContract } from "wagmi";
import { toFunctionSelector, type Address } from "viem";
import { giwaSepolia } from "@/lib/contracts/config";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { adminAuthHeaders, useAdminAuth } from "@/lib/hooks/useAdminAuth";
import type { LaunchpadDrop } from "@/lib/launchpad/drops";
import type { Submission, SubmissionSummary } from "@/lib/launchpad/submissions";

export type AdminRequest = <T>(path: string, init?: { method: string; body?: unknown }) => Promise<T>;

/** Signed calls to /api/admin/launchpad. */
export function useAdminRequest(): AdminRequest {
  const { getAdminAuth } = useAdminAuth();
  return useCallback(
    async <T,>(path: string, init?: { method: string; body?: unknown }) => {
      const isFile = init?.body instanceof Blob;
      const response = await fetch(`/api/admin/launchpad/${path}`, {
        method: init?.method,
        headers: { ...adminAuthHeaders(await getAdminAuth()), ...(isFile ? {} : { "Content-Type": "application/json" }) },
        body: isFile ? (init.body as Blob) : init?.body === undefined ? undefined : JSON.stringify(init.body),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || "The request failed. Please try again.");
      return body as T;
    },
    [getAdminAuth],
  );
}

type DropPatch = Partial<Omit<LaunchpadDrop, "id" | "created_at" | "updated_at">>;

/** Every collection, drafts and hidden ones included, and the calls that change them. */
export function useAdminDrops() {
  const request = useAdminRequest();
  const { wallet } = useAdminAuth();
  const queryClient = useQueryClient();
  const queryKey = ["launchpad", "admin", wallet];

  const query = useQuery({
    queryKey,
    enabled: Boolean(wallet),
    queryFn: () => request<{ collections: LaunchpadDrop[] }>("collections").then((body) => body.collections),
    // Loading may ask the wallet for a signature, so never do it unprompted.
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const store = (change: (drops: LaunchpadDrop[]) => LaunchpadDrop[]) => {
    queryClient.setQueryData<LaunchpadDrop[]>(queryKey, (current) => current && change(current));
    void queryClient.invalidateQueries({ queryKey: ["launchpad", "collections"] });
    // A submission follows the draft made from it.
    void queryClient.invalidateQueries({ queryKey: ["launchpad", "admin-submissions"] });
  };

  return {
    ...query,
    request,
    async create(body: DropPatch & { submission_id?: string }) {
      const { collection } = await request<{ collection: LaunchpadDrop }>("collections", { method: "POST", body });
      store((drops) => [collection, ...drops]);
      return collection;
    },
    async update(id: string, body: DropPatch) {
      const { collection } = await request<{ collection: LaunchpadDrop }>(`collections/${id}`, { method: "PATCH", body });
      store((drops) => drops.map((drop) => (drop.id === id ? collection : drop)));
      return collection;
    },
    async remove(id: string) {
      await request(`collections/${id}`, { method: "DELETE" });
      store((drops) => drops.filter((drop) => drop.id !== id));
    },
  };
}

/** Wallets that may submit a collection, and what they sent. */
export function useAdminSubmissions() {
  const request = useAdminRequest();
  const { wallet } = useAdminAuth();
  const queryClient = useQueryClient();
  const queryKey = ["launchpad", "admin-submissions", wallet];

  const query = useQuery({
    queryKey,
    enabled: Boolean(wallet),
    queryFn: () => request<{ submissions: SubmissionSummary[] }>("submissions").then((body) => body.submissions),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey }),
      queryClient.invalidateQueries({ queryKey: ["launchpad", "admin-submission"] }),
    ]);

  return {
    ...query,
    refresh,
    async grant(wallet: string, requestId?: string) {
      await request("submissions", { method: "POST", body: { wallet, request_id: requestId } });
      await refresh();
    },
    async sendBack(id: string, note: string) {
      await request(`submissions/${id}`, { method: "PATCH", body: { admin_note: note } });
      await refresh();
    },
    async remove(id: string) {
      await request(`submissions/${id}`, { method: "DELETE" });
      await refresh();
    },
  };
}

/** One submission with its form. Never refetched while the admin edits it. */
export function useAdminSubmission(id: string | undefined) {
  const request = useAdminRequest();
  const { wallet } = useAdminAuth();
  return useQuery({
    queryKey: ["launchpad", "admin-submission", wallet, id],
    enabled: Boolean(wallet && id),
    queryFn: () => request<{ submission: Submission }>(`submissions/${id}`).then((body) => body.submission),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

const SET_MAX_SUPPLY = toFunctionSelector("setMaxSupply(uint256)").slice(2);
const PLATFORM_FEE = toFunctionSelector("platformFee()").slice(2);

/**
 * Whether the contract can change its supply and have no phases. Collections
 * deployed before that existed cannot, and a contract's code never changes.
 * Undefined while it is not known.
 */
export const useIsFlexible = (address: Address): boolean | undefined => useHasFunction(address, SET_MAX_SUPPLY);

function useHasFunction(address: Address, selector: string): boolean | undefined {
  const { data } = useBytecode({ address, chainId: giwaSepolia.id, query: { staleTime: Infinity } });
  return data?.includes(selector);
}

export interface PlatformFee {
  /** False for collections deployed before the fee existed. */
  supported: boolean;
  receiver?: Address;
  bps: number;
  /** Collected and not withdrawn yet. */
  owed: bigint;
}

/** The platform's share of a collection's mints. Undefined while it is not known. */
export function usePlatformFee(address: Address): PlatformFee | undefined {
  const supported = useHasFunction(address, PLATFORM_FEE);
  const { data } = useReadContract({
    address,
    chainId: giwaSepolia.id,
    abi: LaunchpadCollectionABI,
    functionName: "platformFee",
    query: { enabled: supported === true },
  });
  if (supported === false) return { supported, bps: 0, owed: 0n };
  return data && { supported: true, receiver: data[0], bps: data[1], owed: data[2] };
}
