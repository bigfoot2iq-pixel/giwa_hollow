"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { idle } from "@/lib/marketplace/idle";

/** The queries that poll, and so were slowed down while the visitor was away. */
const POLLED = new Set(["snapshot", "listings", "offers", "stats", "sales", "activity", "history", "owner", "owned"]);

/** Lets marketplace polling slow down in an unused tab: brings it up to date on return. */
export function WakeRefresh() {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      idle.onWake(() => {
        void queryClient.refetchQueries({
          type: "active",
          stale: true,
          predicate: ({ queryKey }) => queryKey[0] === "market" && POLLED.has(String(queryKey[1])),
        });
      }),
    [queryClient],
  );
  return null;
}
