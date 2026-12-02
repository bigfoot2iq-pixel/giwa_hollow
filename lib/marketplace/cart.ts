"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { Address } from "viem";

/** A listing in the cart. Prices are kept as strings so they persist as JSON. */
export interface CartItem {
  listingId: string;
  collection: Address;
  collectionName: string;
  collectionSlug: string;
  tokenId: string;
  name: string;
  image?: string;
  fullImage?: string;
  currency: Address;
  price: string;
  seller: Address;
}

interface CartState {
  items: CartItem[];
  open: boolean;
  add: (item: CartItem) => void;
  remove: (listingId: string) => void;
  toggle: (item: CartItem) => void;
  clear: () => void;
  removeMany: (listingIds: string[]) => void;
  setOpen: (open: boolean) => void;
  has: (listingId: string) => boolean;
}

/** Most listings one cart checkout will try to buy. */
export const CART_LIMIT = 30;

export const useCart = create<CartState>()(
  persist(
    (set, get) => ({
      items: [],
      open: false,
      add: (item) =>
        set((state) => {
          if (state.items.some((i) => i.listingId === item.listingId)) return state;
          // One listing per token: a re-listed token replaces its old entry.
          const items = state.items.filter(
            (i) => !(i.collection.toLowerCase() === item.collection.toLowerCase() && i.tokenId === item.tokenId),
          );
          return { items: [...items, item].slice(-CART_LIMIT) };
        }),
      remove: (listingId) => set((state) => ({ items: state.items.filter((i) => i.listingId !== listingId) })),
      toggle: (item) => (get().has(item.listingId) ? get().remove(item.listingId) : get().add(item)),
      clear: () => set({ items: [] }),
      removeMany: (ids) => set((state) => ({ items: state.items.filter((i) => !ids.includes(i.listingId)) })),
      setOpen: (open) => set({ open }),
      has: (listingId) => get().items.some((i) => i.listingId === listingId),
    }),
    {
      name: "ariwa-market-cart",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ items: state.items }),
      version: 1,
    },
  ),
);
