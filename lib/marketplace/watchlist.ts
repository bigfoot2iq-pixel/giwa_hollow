"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** Collections the visitor starred on the collections page, kept in this browser. */
interface WatchlistState {
  /** Lower-case collection addresses. */
  addresses: string[];
  toggle: (address: string) => void;
}

export const useWatchlist = create<WatchlistState>()(
  persist(
    (set) => ({
      addresses: [],
      toggle: (address) =>
        set((state) => {
          const key = address.toLowerCase();
          return {
            addresses: state.addresses.includes(key)
              ? state.addresses.filter((a) => a !== key)
              : [...state.addresses, key],
          };
        }),
    }),
    {
      name: "ariwa-market-watchlist",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ addresses: state.addresses }),
      version: 1,
    },
  ),
);
