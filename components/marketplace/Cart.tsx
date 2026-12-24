"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "@/components/ui/link";
import { useQuery } from "@tanstack/react-query";
import { useAccount, usePublicClient } from "wagmi";
import type { Address } from "viem";
import { ShoppingBag, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { AriwaMarketplaceABI } from "@/lib/contracts/AriwaMarketplaceABI";
import { MARKETPLACE_ADDRESS } from "@/lib/marketplace/config";
import { useCart } from "@/lib/marketplace/cart";
import { sameAddress } from "@/lib/marketplace/format";
import { currencyOf, useCurrencies, useMarketCollections } from "@/lib/marketplace/hooks/collections";
import { toListing } from "@/lib/marketplace/hooks/orders";
import type { MarketListing } from "@/lib/marketplace/types";
import { CheckoutDialog, type CheckoutLine } from "./dialogs";
import { NftImage, PriceTag } from "./ui";

/** Floating cart button + slide-over, mounted once by the marketplace layout. */
export function CartLauncher() {
  const count = useCart((s) => s.items.length);
  const setOpen = useCart((s) => s.setOpen);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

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
      {hydrated && <CartDrawer />}
    </>
  );
}

function CartDrawer() {
  const { items, open, setOpen, remove, clear } = useCart();
  const { address } = useAccount();
  const client = usePublicClient();
  const { registry } = useCurrencies();
  const { data: collections } = useMarketCollections();
  const [checkout, setCheckout] = useState(false);

  // Re-read every cart line from the chain: prices and validity can change.
  const ids = items.map((i) => BigInt(i.listingId));
  const live = useQuery({
    queryKey: ["market", "cart", items.map((i) => i.listingId).join(",")],
    enabled: open && Boolean(client) && ids.length > 0,
    refetchInterval: open ? 15_000 : false,
    queryFn: async () => {
      const [rows, valid] = (await client!.readContract({
        address: MARKETPLACE_ADDRESS as Address,
        abi: AriwaMarketplaceABI,
        functionName: "getListings",
        args: [ids],
      })) as unknown as readonly [readonly Parameters<typeof toListing>[1][], readonly boolean[]];
      return new Map(ids.map((id, i) => [id.toString(), toListing(id, rows[i], valid[i])]));
    },
  });

  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // A closed drawer stays mounted for its slide animation; keep it out of
    // the tab order and the accessibility tree.
    if (panelRef.current) panelRef.current.inert = !open;
    if (!open) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !checkout && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [open, checkout, setOpen]);

  const lines: CheckoutLine[] = useMemo(() => {
    const byAddress = new Map((collections ?? []).map((c) => [c.address.toLowerCase(), c]));
    return items
      .map((item): CheckoutLine | null => {
        const collection = byAddress.get(item.collection.toLowerCase());
        if (!collection) return null;
        const listing: MarketListing =
          live.data?.get(item.listingId) ?? {
            id: BigInt(item.listingId),
            seller: item.seller,
            expiry: 0,
            active: true,
            collection: item.collection,
            createdAt: 0,
            currency: item.currency,
            tokenId: BigInt(item.tokenId),
            price: BigInt(item.price),
            valid: true,
          };
        return { listing, item: { collection, tokenId: BigInt(item.tokenId), name: item.name, image: item.image, fullImage: item.fullImage } };
      })
      .filter((line): line is CheckoutLine => line !== null);
  }, [items, collections, live.data]);

  const totals = new Map<string, bigint>();
  for (const line of lines) {
    if (!line.listing.valid || sameAddress(line.listing.seller, address)) continue;
    const key = line.listing.currency.toLowerCase();
    totals.set(key, (totals.get(key) ?? 0n) + line.listing.price);
  }

  if (typeof document === "undefined") return null;

  return createPortal(
    <>
      <div
        className={cn("fixed inset-0 z-[80] bg-[#1d1826]/40 backdrop-blur-[2px] transition-opacity", open ? "opacity-100" : "pointer-events-none opacity-0")}
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Cart"
        className={cn(
          "fixed inset-y-0 right-0 z-[85] flex w-full max-w-[420px] flex-col border-l border-ink/10 bg-paper transition-[transform,box-shadow] duration-300",
          // No shadow while closed: it would reach back over the edge of the page.
          open ? "translate-x-0 shadow-[-30px_0_80px_-40px_rgba(29,24,38,0.7)]" : "translate-x-full",
        )}
      >
        <div className="flex items-center justify-between border-b border-ink/[0.07] px-5 py-4">
          <div>
            <p className="font-mono text-[9px] uppercase tracking-[0.2em] text-iris">Your cart</p>
            <h2 className="mt-1 font-header text-xl font-extrabold tracking-[-0.03em] text-ink">
              {items.length} {items.length === 1 ? "item" : "items"}
            </h2>
          </div>
          <div className="flex items-center gap-1">
            {items.length > 0 && (
              <button type="button" onClick={clear} className="rounded-full px-3 py-1.5 text-[11px] font-semibold text-ink-mute hover:text-ink">Clear all</button>
            )}
            <button type="button" onClick={() => setOpen(false)} aria-label="Close cart" className="inline-flex size-9 items-center justify-center rounded-full border border-ink/10 text-ink-mute hover:text-ink">
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4">
          {items.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <span className="flex size-14 items-center justify-center rounded-2xl bg-lilac/60 text-lilac-ink"><ShoppingBag className="size-6" /></span>
              <p className="mt-4 font-header text-lg font-extrabold text-ink">Your cart is empty</p>
              <p className="mt-1 text-[12px] text-ink-mute">Add listed items and buy them in one transaction.</p>
              <Link href="/marketplace" onClick={() => setOpen(false)} className="btn-soft mt-5 h-10! px-4! text-[12px]!">Explore</Link>
            </div>
          ) : (
            <ul className="space-y-2">
              {lines.map((line) => {
                const unavailable = !line.listing.valid;
                const own = sameAddress(line.listing.seller, address);
                return (
                  <li key={line.listing.id.toString()} className="group flex items-center gap-3 rounded-2xl border border-ink/[0.07] bg-cream/40 p-2.5">
                    <Link href={`/marketplace/${line.item.collection.slug}/${line.item.tokenId}`} onClick={() => setOpen(false)}>
                      <NftImage sources={[line.item.image, line.item.fullImage]} alt="" className={cn("size-14 shrink-0 rounded-xl", unavailable && "opacity-40")} />
                    </Link>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold text-ink">{line.item.name}</p>
                      <p className="truncate font-mono text-[9px] uppercase tracking-[0.12em] text-ink-mute">{line.item.collection.meta.name}</p>
                      {(unavailable || own) && (
                        <p className="mt-0.5 text-[10.5px] text-danger-ink">{own ? "Your own listing" : "No longer available"}</p>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <PriceTag amount={line.listing.price} currency={currencyOf(registry, line.listing.currency)} className={cn("text-[12.5px] font-bold", unavailable ? "text-ink-faint line-through" : "text-ink")} />
                      <button type="button" onClick={() => remove(line.listing.id.toString())} aria-label={`Remove ${line.item.name}`} className="text-ink-faint transition hover:text-danger">
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {items.length > 0 && (
          <div className="border-t border-ink/[0.07] bg-cream/40 px-5 py-4">
            <dl className="mb-3 space-y-1.5 text-[12.5px]">
              {[...totals.entries()].map(([currency, amount]) => (
                <div key={currency} className="flex justify-between">
                  <dt className="text-ink-soft">Total {currencyOf(registry, currency as Address).symbol}</dt>
                  <dd className="font-header font-extrabold text-ink"><PriceTag amount={amount} currency={currencyOf(registry, currency as Address)} compact={false} /></dd>
                </div>
              ))}
            </dl>
            <button type="button" disabled={totals.size === 0} onClick={() => setCheckout(true)} className="btn-iris h-12! w-full">
              Complete purchase
            </button>
          </div>
        )}
      </aside>
      {checkout && (
        <CheckoutDialog
          open
          fromCart
          lines={lines}
          onClose={() => {
            setCheckout(false);
          }}
        />
      )}
    </>,
    document.body,
  );
}
