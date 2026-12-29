"use client";

import { useEffect, useState } from "react";
import { ShoppingBag } from "lucide-react";
import { useCart } from "@/lib/marketplace/cart";
import { CartDrawer } from "./lazy";

/** Floating cart button + slide-over, mounted once by the marketplace layout. */
export function CartLauncher() {
  const count = useCart((s) => s.items.length);
  const setOpen = useCart((s) => s.setOpen);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  // The drawer is loaded with the first item and then stays, so it can slide shut.
  const open = useCart((s) => s.open);
  const [drawer, setDrawer] = useState(false);
  if (hydrated && !drawer && (count > 0 || open)) setDrawer(true);

  return (
    <>
      {hydrated && count > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Open cart (${count} items)`}
          className="fixed bottom-5 right-5 z-40 inline-flex h-14 items-center gap-2.5 rounded-full bg-ink pl-5 pr-2 text-cream shadow-[0_20px_50px_-18px_rgba(29,24,38,0.9)] transition hover:-translate-y-0.5"
        >
          <ShoppingBag className="size-4.5" />
          <span className="text-[13px] font-semibold">Cart</span>
          <span className="flex size-10 items-center justify-center rounded-full bg-iris font-mono text-[12px] font-bold text-white">{count}</span>
        </button>
      )}
      {drawer && <CartDrawer />}
    </>
  );
}
