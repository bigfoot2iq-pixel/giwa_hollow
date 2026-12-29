"use client";

import { ArrowUpRight, Globe, Send } from "lucide-react";
import type { Address } from "viem";
import { cn } from "@/lib/utils/cn";
import { bannerSrcSet } from "@/lib/marketplace/banner";
import { COLLECTION_BANNER_OVERRIDES, EXPLORER_URL, NATIVE_CURRENCY } from "@/lib/marketplace/config";
import { formatAmount, formatBps, formatCount } from "@/lib/marketplace/format";
import { fillTemplate, resolveMediaUrl } from "@/lib/marketplace/metadata";
import { currencyOf, toEthValue } from "@/lib/marketplace/hooks/collections";
import type { CollectionStats } from "@/lib/marketplace/hooks/tokens";
import type { CollectionManifest } from "@/lib/marketplace/manifest";
import type { CurrencyInfo, MarketCollection, MarketListing, MarketOffer } from "@/lib/marketplace/types";
import { CollectionAvatar, CopyButton, PriceTag, Skeleton, Stat, VerifiedBadge } from "./ui";

function XIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function DiscordIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

/** Wide art strip: the collection's banner, or a mosaic of its own pieces. */
export function CollectionBanner({
  collection,
  manifest,
  className,
  imageClassName,
  // 1080 is enough behind the gradient; the 1500 px file can be six times larger.
  sizes = "(min-width: 1080px) 1080px, 100vw",
}: {
  collection: MarketCollection;
  manifest?: CollectionManifest;
  className?: string;
  /** Extra classes for the banner image, e.g. an object-position. */
  imageClassName?: string;
  /** How wide the picture is drawn; a cropped banner is wider than its box. */
  sizes?: string;
}) {
  const banner = COLLECTION_BANNER_OVERRIDES[collection.slug] ?? collection.meta.banner;
  const template = collection.meta.thumbnail;
  const count = manifest?.count ?? collection.meta.supply ?? 0;
  const start = manifest?.startId ?? collection.meta.startTokenId ?? 1;
  // Spread picks across the collection, deterministic per collection.
  const picks =
    !banner && template && count > 0
      ? Array.from({ length: 12 }, (_, i) => start + ((i * 197 + 41) % Math.max(1, count)))
      : [];

  return (
    <div className={cn("relative overflow-hidden", className)}>
      {banner ? (
        <>
          {/* Shows through when the banner's host does not answer. */}
          <div className="pastel-panel absolute inset-0" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={banner}
            // Before src, or the browser starts on the largest file.
            sizes={sizes}
            srcSet={bannerSrcSet(banner)}
            src={banner}
            alt=""
            decoding="async"
            onError={(event) => {
              event.currentTarget.style.visibility = "hidden";
            }}
            className={cn("absolute inset-0 size-full object-cover", imageClassName)}
          />
        </>
      ) : picks.length ? (
        <div className="absolute inset-0 grid grid-cols-6 grid-rows-2 sm:grid-cols-12 sm:grid-rows-1">
          {picks.map((id, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={`${id}-${i}`}
              src={resolveMediaUrl(fillTemplate(template!, id))}
              alt=""
              loading="lazy"
              onError={(event) => {
                event.currentTarget.style.visibility = "hidden";
              }}
              className="size-full object-cover"
            />
          ))}
        </div>
      ) : (
        <div className="pastel-panel absolute inset-0" />
      )}
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(29,24,38,0.05)_0%,rgba(29,24,38,0.15)_45%,rgba(29,24,38,0.78)_100%)]" />
    </div>
  );
}

export function CollectionHeader({
  collection,
  manifest,
  stats,
  statsLoading,
  floor,
  floorByCurrency,
  bestOffer,
  listedCount,
  registry,
  ethPerAriwa,
  actions,
  actionsNote,
  fallbackSupply,
  fallbackSupplyPartial,
}: {
  collection: MarketCollection;
  manifest?: CollectionManifest;
  stats?: CollectionStats;
  statsLoading: boolean;
  floor?: { listing: MarketListing; ethValue: bigint };
  floorByCurrency: Map<string, bigint>;
  bestOffer?: MarketOffer;
  listedCount: number;
  registry: Map<string, CurrencyInfo>;
  ethPerAriwa: bigint | undefined;
  actions?: React.ReactNode;
  /** Reward hints shown under the collection actions. */
  actionsNote?: React.ReactNode;
  /** Discovered token count, for contracts without totalSupply. */
  fallbackSupply?: number;
  /** More tokens are still being discovered: show the count with a "+". */
  fallbackSupplyPartial?: boolean;
}) {
  const meta = collection.meta;
  const supply = stats?.supply ?? manifest?.count ?? meta.supply ?? fallbackSupply;
  const supplyFromFallback =
    stats?.supply === undefined && manifest?.count === undefined && meta.supply === undefined;
  const supplyPartial = supplyFromFallback && fallbackSupplyPartial === true;

  let volumeEth: bigint | undefined = 0n;
  stats?.volumeByCurrency.forEach((amount, currency) => {
    const value = toEthValue(amount, currency as Address, ethPerAriwa);
    if (value === undefined) volumeEth = undefined;
    else if (volumeEth !== undefined) volumeEth += value;
  });
  const eth = currencyOf(registry, NATIVE_CURRENCY);

  const links = [
    meta.website && { href: meta.website, label: "Website", icon: <Globe className="size-4" /> },
    meta.x && { href: meta.x, label: "X", icon: <XIcon className="size-3.5" /> },
    meta.discord && { href: meta.discord, label: "Discord", icon: <DiscordIcon className="size-4" /> },
    meta.telegram && { href: meta.telegram, label: "Telegram", icon: <Send className="size-4" /> },
    { href: `${EXPLORER_URL}/token/${collection.address}`, label: "GIWA explorer", icon: <ArrowUpRight className="size-4" /> },
  ].filter(Boolean) as { href: string; label: string; icon: React.ReactNode }[];

  return (
    <section>
      <div className="relative">
        <CollectionBanner collection={collection} manifest={manifest} className="h-[220px] rounded-[30px] border border-ink/10 sm:h-[300px]" />
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-4 p-5 sm:p-7">
          <div className="flex min-w-0 items-end gap-4">
            <CollectionAvatar
              src={meta.image}
              name={meta.name}
              className="size-20 rounded-[22px] border-4 border-white/80 text-3xl shadow-[0_18px_40px_-18px_rgba(0,0,0,0.6)] sm:size-24"
            />
            <div className="min-w-0 pb-1 text-white">
              <div className="flex items-center gap-2">
                <h1 className="truncate font-header text-[clamp(1.6rem,4vw,2.6rem)] font-extrabold leading-none tracking-[-0.04em] drop-shadow-[0_2px_12px_rgba(0,0,0,0.35)]">
                  {meta.name}
                </h1>
                <VerifiedBadge meta={meta} className="size-5 fill-white text-iris sm:size-6" />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] tracking-[0.06em] text-white/80">
                <span className="inline-flex items-center gap-1">
                  {collection.address.slice(0, 6)}…{collection.address.slice(-4)}
                  <span className="text-white"><CopyButton value={collection.address} label="Copy contract address" /></span>
                </span>
                <span>ERC-721</span>
                <span>GIWA Sepolia</span>
                <span>Creator earnings {formatBps(collection.royaltyBps)}</span>
                {!collection.enabled && <span className="rounded-full bg-warning px-2 py-0.5 text-white">Trading paused</span>}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {links.map((link) => (
              <a
                key={link.href}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={link.label}
                title={link.label}
                className="flex size-10 items-center justify-center rounded-full border border-white/25 bg-white/15 text-white backdrop-blur-md transition hover:bg-white/30"
              >
                {link.icon}
              </a>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
        <div className="min-w-0" />
        {actions && (
          <div className="flex flex-col gap-2 lg:items-end">
            <div className="flex flex-wrap gap-2 lg:justify-end">{actions}</div>
            {actionsNote && (
              <div className="flex flex-wrap gap-1.5 empty:hidden lg:justify-end">
                {actionsNote}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="ui-container mt-6 grid grid-cols-2 gap-x-6 gap-y-5 rounded-[24px] px-5 py-5 sm:grid-cols-4 lg:grid-cols-7 sm:px-6">
        <Stat
          label="Floor"
          sub={
            floorByCurrency.size > 1
              ? [...floorByCurrency.entries()]
                  .filter(([c]) => c !== floor?.listing.currency.toLowerCase())
                  .map(([c, p]) => {
                    const info = currencyOf(registry, c as Address);
                    return `${formatAmount(p, info.decimals)} ${info.symbol}`;
                  })
                  .join(" · ")
              : undefined
          }
        >
          {floor ? <PriceTag amount={floor.listing.price} currency={currencyOf(registry, floor.listing.currency)} /> : floorByCurrency.size ? (
            <PriceTag amount={[...floorByCurrency.values()][0]} currency={currencyOf(registry, [...floorByCurrency.keys()][0] as Address)} />
          ) : "—"}
        </Stat>
        <Stat label="Top offer">
          {bestOffer ? <PriceTag amount={bestOffer.price} currency={currencyOf(registry, bestOffer.currency)} /> : "—"}
        </Stat>
        <Stat label="Total volume" sub={volumeEth !== undefined && stats && stats.volumeByCurrency.size > 1 ? "ETH equivalent" : undefined}>
          {statsLoading ? <Skeleton className="h-5 w-16" /> : <PriceTag amount={volumeEth ?? stats?.volumeByCurrency.get(NATIVE_CURRENCY) ?? 0n} currency={eth} />}
        </Stat>
        <Stat label="Sales">{statsLoading ? <Skeleton className="h-5 w-10" /> : formatCount(stats?.sales ?? 0)}</Stat>
        <Stat label="Listed" sub={supply ? `${((listedCount / supply) * 100).toFixed(listedCount / supply < 0.01 && listedCount > 0 ? 2 : 1)}% of supply` : undefined}>
          {formatCount(listedCount)}
        </Stat>
        <Stat
          label="Owners"
          sub={
            supply && stats?.owners && !supplyPartial && stats.owners <= supply
              ? `${((stats.owners / supply) * 100).toFixed(0)}% unique`
              : undefined
          }
        >
          {statsLoading ? <Skeleton className="h-5 w-12" /> : formatCount(stats?.owners)}
        </Stat>
        <Stat label="Items">
          {supply !== undefined ? (
            <>
              {formatCount(supply)}
              {supplyPartial ? "+" : null}
            </>
          ) : statsLoading ? (
            <Skeleton className="h-5 w-12" />
          ) : (
            "—"
          )}
        </Stat>
      </div>
    </section>
  );
}
