"use client";

import { useQuery } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import type { SubmissionStatus } from "./submissions";

export const creatorUpdatesKey = (wallet: string | undefined) => ["launchpad", "creator-updates", wallet];

/** Statuses of the connected wallet's collections that changed since it last looked. */
export function useCreatorUpdates(): SubmissionStatus[] {
  const { address } = useAccount();
  const wallet = address?.toLowerCase();
  const { data } = useQuery({
    queryKey: creatorUpdatesKey(wallet),
    enabled: Boolean(wallet),
    queryFn: async () => {
      const response = await fetch(`/api/launchpad/submissions/updates?wallet=${wallet}`);
      if (!response.ok) throw new Error("Could not check for updates.");
      return ((await response.json()) as { updates: SubmissionStatus[] }).updates;
    },
    // On every page, so it asks seldom: when the tab is opened again, or every few minutes.
    staleTime: 60_000,
    refetchInterval: 3 * 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  return data ?? [];
}
