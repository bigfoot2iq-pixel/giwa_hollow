"use client";

import { memo } from "react";
import Link from "@/components/ui/link";
import { Check, Loader2, ShoppingBag, Tag, Zap } from "lucide-react";
import type { Address } from "viem";
import { cn } from "@/lib/utils/cn";
import { useCart } from "@/lib/marketplace/cart";
import { formatTokenId, sameAddress } from "@/lib/marketplace/format";
import { currencyOf } from "@/lib/marketplace/hooks/collections";
import { useMarketSyncing } from "@/lib/marketplace/hooks/flow";
import { thumbnailFor, useTokenMeta } from "@/lib/marketplace/hooks/tokens";
import type { CollectionManifest } from "@/lib/marketplace/manifest";
import type { CurrencyInfo, MarketCollection, MarketListing, TokenMeta } from "@/lib/marketplace/types";
import { PointsReward } from "./PointsReward";
import { NftImage, PriceTag } from "./ui";

export function itemHref(collection: MarketCollection, tokenId: bigint) {
  return `/marketplace/${collection.slug}/${tokenId}`;
}

interface NftCardProps {
  collection: MarketCollection;
  tokenId: bigint;
  meta?: TokenMeta | null;
  manifest?: CollectionManifest;
  manifestFailed?: boolean;
  listing?: MarketListing;
  registry: Map<string, CurrencyInfo>;
  viewer?: Address;
  /** Owned view (profile page): show List instead of Buy. */
  owned?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onSelect?: (meta: TokenMeta | null) => void;
  onBuy?: (listing: MarketListing, meta: TokenMeta | null) => void;
  onList?: (meta: TokenMeta | null) => void;
  compact?: boolean;
  /** Above the fold: fetch the picture first. */
  priority?: boolean;
  /** Extra classes on the card (e.g. the grid's entrance animation). */
  className?: string;
}

function NftCardInner({
  collection,
  tokenId,
  meta: given,
  manifest,
  manifestFailed,
  listing,
  registry,
  viewer,
  owned,
  selectable,
  selected,
  onSelect,
  onBuy,
  onList,
  compact,
  priority,
  className,
}: NftCardProps) {
  const fetched = useTokenMeta(given ? null : collection, given ? undefined : tokenId, manifest, manifestFailed);
  const meta = given ?? fetched.meta;
  // The static thumbnail URL needs no metadata: start loading it right away.
  const thumbnail = meta?.thumbnail ?? thumbnailFor(collection, tokenId);
  const name = meta?.name ?? `${collection.meta.name} #${formatTokenId(tokenId)}`;
  const inCart = useCart((s) => (listing ? s.items.some((i) => i.listingId === listing.id.toString()) : false));
  const toggleCart = useCart((s) => s.toggle);
  const ownListing = listing && sameAddress(listing.seller, viewer);
  const syncing = useMarketSyncing();

  const cartItem = listing
    ? {
        listingId: listing.id.toString(),
        collection: collection.address,
        collectionName: collection.meta.name,
        collectionSlug: collection.slug,
        tokenId: tokenId.toString(),
        name,
        image: meta?.thumbnail ?? meta?.image,
        fullImage: meta?.image,
        currency: listing.currency,
        price: listing.price.toString(),
        seller: listing.seller,
      }
    : null;

  return (
    <div
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-[20px] border bg-paper shadow-[0_22px_44px_-38px_rgba(39,33,50,0.65)] transition duration-300",
        selected || inCart
          ? "border-iris/60 ring-2 ring-iris/30"
          : "border-ink/10 hover:-translate-y-1 hover:border-iris/25 hover:shadow-[0_28px_54px_-34px_rgba(39,33,50,0.55)]",
        className,
      )}
    >
      <Link prefetch={false} href={itemHref(collection, tokenId)} className="relative block aspect-square overflow-hidden" aria-label={name}>
        <NftImage
          sources={[thumbnail, meta?.image]}
          alt={name}
          loading={!given && fetched.isLoading}
          eager={priority}
          className="size-full"
          imgClassName="transition duration-700 ease-out group-hover:scale-[1.05]"
        />
        {meta?.rank !== undefined && (
          <span className="absolute left-2.5 top-2.5 rounded-full border border-white/20 bg-[#1d1826]/65 px-2 py-1 font-mono text-[9px] font-medium tracking-[0.06em] text-white backdrop-blur-md">
            #{meta.rank} rarity
          </span>
        )}
      </Link>

      {selectable && (
        <button
          type="button"
          onClick={() => onSelect?.(meta)}
          aria-pressed={selected}
          aria-label={selected ? `Deselect ${name}` : `Select ${name}`}
          className={cn(
            "absolute right-2.5 top-2.5 flex size-7 items-center justify-center rounded-full border backdrop-blur-md transition",
            selected ? "border-iris bg-iris text-white" : "border-white/40 bg-[#1d1826]/35 text-transparent hover:text-white/80",
          )}
        >
          <Check className="size-3.5" />
        </button>
      )}
      {!selectable && inCart && (
        <span className="absolute right-2.5 top-2.5 flex size-7 items-center justify-center rounded-full bg-iris text-white shadow-lg">
          <Check className="size-3.5" />
        </span>
      )}

      <div className={cn("flex flex-1 flex-col px-3.5 pt-3", compact ? "pb-3" : "pb-3.5")}>
        <Link prefetch={false} href={itemHref(collection, tokenId)} className="truncate font-header text-[13px] font-extrabold tracking-[-0.02em] text-ink hover:text-iris-deep">
          {name}
        </Link>
        <div className="mt-2 flex min-h-[22px] items-center justify-between gap-2">
          {listing ? (
            <PriceTag
              amount={listing.price}
              currency={currencyOf(registry, listing.currency)}
              className="text-[13px] font-bold text-ink"
            />
          ) : (
            <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">Not listed</span>
          )}
          {ownListing && <span className="pill !px-2 !py-0.5 !text-[8px]">Yours</span>}
        </div>
        {!compact && (
          <div className="mt-1.5 empty:hidden">
            {owned ? (
              <PointsReward collection={collection} activity="listing" variant="mini" />
            ) : listing ? (
              <PointsReward collection={collection} activity="sale" variant="mini" />
            ) : null}
          </div>
        )}
      </div>

      {/* Hover actions */}
      {(listing && !ownListing && !owned) || owned ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex translate-y-full gap-1 p-2 transition duration-200 group-focus-within:pointer-events-auto group-focus-within:translate-y-0 group-hover:pointer-events-auto group-hover:translate-y-0 max-sm:pointer-events-auto max-sm:static max-sm:translate-y-0 max-sm:px-3 max-sm:pb-3 max-sm:pt-0">
          {owned ? (
            <button
              type="button"
              onClick={() => onList?.(meta)}
              disabled={syncing}
              className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink text-[11px] font-semibold text-cream shadow-lg transition hover:bg-ink-soft disabled:cursor-wait disabled:opacity-80"
            >
              {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <Tag className="size-3.5" />}
              {syncing ? "Updating…" : listing ? "Edit listing" : "List for sale"}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => listing && onBuy?.(listing, meta)}
                disabled={syncing}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-iris text-[11px] font-semibold text-white shadow-lg transition hover:brightness-110 disabled:cursor-wait disabled:opacity-80"
              >
                {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <Zap className="size-3.5" />}
                {syncing ? "Updating…" : "Buy now"}
              </button>
              <button
                type="button"
                aria-label={inCart ? "Remove from cart" : "Add to cart"}
                title={inCart ? "Remove from cart" : "Add to cart"}
                onClick={() => cartItem && toggleCart(cartItem)}
                className={cn(
                  "flex size-9 items-center justify-center rounded-xl shadow-lg transition",
                  inCart ? "bg-ink text-cream" : "bg-paper text-ink hover:bg-cream",
                )}
              >
                {inCart ? <Check className="size-3.5" /> : <ShoppingBag className="size-3.5" />}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export const NftCard = memo(NftCardInner);

export function NftCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-[20px] border border-ink/10 bg-paper" aria-hidden="true">
      <div className="aspect-square animate-pulse bg-ink/[0.06]" />
      <div className="space-y-2 px-3.5 py-3">
        <div className="h-3 w-24 animate-pulse rounded bg-ink/10" />
        <div className="h-3 w-14 animate-pulse rounded bg-ink/[0.06]" />
      </div>
    </div>
  );
}
