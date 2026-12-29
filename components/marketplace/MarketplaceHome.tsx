"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import { useAccount } from "wagmi";
import type { Address } from "viem";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  HandCoins,
  Loader2,
  Rocket,
  ShieldCheck,
  ShoppingCart,
  Tag,
} from "lucide-react";
import {
  COLLECTION_BANNER_OVERRIDES,
  IS_MARKETPLACE_CONFIGURED,
  MARKETPLACE_INDEXER,
  NATIVE_CURRENCY,
  isAriwaCollection,
} from "@/lib/marketplace/config";
import { cn } from "@/lib/utils/cn";
import { formatCount, timeAgo } from "@/lib/marketplace/format";
import {
  currencyOf,
  toEthValue,
  useAriwaEthRate,
  useCurrencies,
  useMarketCollections,
  useNow,
} from "@/lib/marketplace/hooks/collections";
import {
  useCollectionListings,
  useCollectionOrderSummary,
  useCollectionsOrderSummaries,
  type CollectionOrderSummary,
} from "@/lib/marketplace/hooks/orders";
import { useNearViewport } from "@/lib/marketplace/hooks/near";
import {
  manifestTokenMeta,
  useCollectionManifest,
  useCollectionStats,
  useCollectionsStats,
  useTokenMeta,
  type CollectionStats,
} from "@/lib/marketplace/hooks/tokens";
import { MARKET_FEED_SIZE, useActivityFeed, useMarketSales } from "@/lib/marketplace/hooks/activity";
import { fetchActivityFeed, fetchMarketSales } from "@/lib/marketplace/activity";
import { SNAPSHOTS_ENABLED, snapshots } from "@/lib/marketplace/snapshot-client";
import { comparePinned, salesLookback } from "@/lib/marketplace/rankings";
import type { ActivityItem, MarketCollection } from "@/lib/marketplace/types";
import { CollectionBanner } from "./CollectionHeader";
import { NftCard, NftCardSkeleton } from "./NftCard";
import { MarketplacePointsPanel } from "./PointsPanel";
import { CollectionAvatar, EmptyState, NftImage, PriceTag, Skeleton, VerifiedBadge } from "./ui";

export function MarketplaceHome() {
  const { data: collections, isLoading, isError } = useMarketCollections();
  const featured = useMemo(
    () => collections?.find((c) => c.meta.featured && c.enabled) ?? collections?.find((c) => c.enabled),
    [collections],
  );

  if (!IS_MARKETPLACE_CONFIGURED) {
    return (
      <div className="page-shell">
        <EmptyState title="The marketplace is not configured" body="Set NEXT_PUBLIC_MARKETPLACE_ADDRESS after deploying AriwaMarketplace." />
      </div>
    );
  }

  return (
    <div className="page-shell space-y-14 !pt-8">
      <section className="grid gap-8 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-center">
        <div>
          <p className="eyebrow">ARIWA Marketplace</p>
          <h1 className="display mt-5 text-[clamp(2.6rem,6vw,4.6rem)] text-ink">
            Collect the <span className="text-gradient">residents</span> of GIWA.
          </h1>
          <p className="mt-5 max-w-lg text-[14px] leading-7 text-ink-soft">
            Buy, sell and make offers on curated GIWA collections. Get paid in ETH or ARIWA, keep your NFT in
            your wallet until it sells, and settle every trade on-chain.
          </p>
          <div className="mt-7 flex flex-wrap gap-2.5">
            {featured ? (
              <Link href={`/marketplace/${featured.slug}`} className="btn-iris h-12! px-6!">
                Explore {featured.meta.name}
                <ArrowRight className="size-4" />
              </Link>
            ) : null}
            <Link href="/marketplace/ariwa" className="btn-soft h-12! px-5!">
              <ShoppingCart className="size-4" />
              Buy ARIWA NFT
            </Link>
          </div>
          <div className="mt-8 grid max-w-lg grid-cols-3 gap-3">
            {[
              { icon: ShieldCheck, label: "Curated listings", body: "Every collection is reviewed by ARIWA." },
              { icon: HandCoins, label: "ETH or ARIWA", body: "Sellers choose the currency" },
              { icon: Tag, label: "Non-custodial", body: "NFTs stay in your wallet" },
            ].map(({ icon: Icon, label, body }) => (
              <div key={label} className="rounded-2xl border border-ink/[0.07] bg-paper/50 p-3">
                <Icon className="size-4 text-iris" />
                <p className="mt-2 text-[12px] font-semibold text-ink">{label}</p>
                <p className="mt-0.5 text-[10.5px] leading-4 text-ink-mute">{body}</p>
              </div>
            ))}
          </div>
        </div>

        {isLoading ? (
          <Skeleton className="h-[420px] rounded-[32px]" />
        ) : featured ? (
          <FeaturedCard collection={featured} />
        ) : (
          <EmptyState title={isError ? "GIWA did not answer" : "No collections yet"} body="Collections appear here once they are launched." />
        )}
      </section>

      <MarketplacePointsPanel />

      <section>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Collections</p>
            <h2 className="display mt-3 text-[clamp(1.8rem,3.4vw,2.6rem)] text-ink">Top collections</h2>
            <p className="mt-2 text-[12px] text-ink-mute">
              Ranked by 24h volume; click a volume column to re-sort. All prices in ETH; ARIWA amounts are converted at the live pool rate.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/marketplace/request" className="btn-soft h-10! px-4! text-[12px]!">
              <Rocket className="size-3.5" />
              List your collection
            </Link>
            <Link href="/marketplace/collections" className="btn-ink h-10! px-4! text-[12px]!">
              View all collections
              <ArrowRight className="size-3.5" />
            </Link>
          </div>
        </div>
        <TopCollections collections={collections} isLoading={isLoading} />
      </section>

      {featured && <FreshListings collection={featured} />}

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:items-stretch">
        <RecentSales collections={collections ?? []} />
        <div className="pastel-panel relative min-h-[420px] overflow-hidden rounded-[30px] border border-ink/10 p-7 sm:p-9">
          <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-14 size-48 rounded-full bg-iris/20 blur-3xl" />
          <p className="eyebrow">For creators</p>
          <h2 className="display mt-4 text-[clamp(1.7rem,3vw,2.3rem)] text-ink">Bring your collection to ARIWA.</h2>
          <p className="mt-4 max-w-md text-[13px] leading-6 text-ink-soft">
            Request a listing for any ERC-721 on GIWA. We verify the contract and creator, then launch it with
            your creator earnings, banner and links.
          </p>
          <ol className="mt-6 space-y-2.5 text-[12.5px] text-ink-soft">
            {["Submit your contract and details", "We review the collection", "Launch: trading opens instantly"].map((step, i) => (
              <li key={step} className="flex items-center gap-3">
                <span className="flex size-6 items-center justify-center rounded-full bg-ink font-mono text-[10px] text-cream">{i + 1}</span>
                {step}
              </li>
            ))}
          </ol>
          <Link href="/marketplace/request" className="btn-ink mt-7 h-12! px-6!">
            Request a listing
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </section>
    </div>
  );
}

function FeaturedCard({ collection }: { collection: MarketCollection }) {
  const { registry, accepted } = useCurrencies();
  const manifest = useCollectionManifest(collection);
  const orders = useCollectionOrderSummary(collection.address);
  const ethPerAriwa = useAriwaEthRate();
  const stats = useCollectionStats(collection, accepted.map((c) => c.address));
  let volume: bigint | undefined = 0n;
  stats.data?.volumeByCurrency.forEach((amount, currency) => {
    const v = toEthValue(amount, currency as Address, ethPerAriwa);
    volume = v === undefined || volume === undefined ? undefined : volume + v;
  });

  return (
    <Link
      href={`/marketplace/${collection.slug}`}
      className="group relative block overflow-hidden rounded-[32px] border border-ink/10 shadow-[0_40px_80px_-50px_rgba(39,33,50,0.8)]"
    >
      <CollectionBanner
        collection={collection}
        manifest={manifest.data}
        className="h-[420px] transition duration-700 group-hover:scale-[1.02]"
        // 3:1 art cropped to a 420px tall card.
        sizes="1260px"
        imageClassName={COLLECTION_BANNER_OVERRIDES[collection.slug] ? "object-right" : undefined}
      />
      <div className="absolute inset-x-0 bottom-0 p-6 sm:p-8">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 font-mono text-[9px] uppercase tracking-[0.18em] text-white backdrop-blur-md">
          <span className="live-dot !size-1.5" /> Featured
        </span>
        <div className="mt-4 flex items-center gap-3">
          <CollectionAvatar src={collection.meta.image} name={collection.meta.name} className="size-14 rounded-2xl border-2 border-white/80" />
          <div>
            <p className="flex items-center gap-2 font-header text-3xl font-extrabold tracking-[-0.04em] text-white">
              {collection.meta.name}
              <VerifiedBadge meta={collection.meta} className="size-5 fill-white text-iris" />
            </p>
            <p className="font-mono text-[10px] tracking-[0.06em] text-white/75">
              {formatCount(stats.data?.supply ?? manifest.data?.count)} items · {formatCount(stats.data?.owners)} owners
            </p>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-3 gap-2 rounded-2xl border border-white/20 bg-[#1d1826]/40 p-3 text-white backdrop-blur-md">
          <div>
            <p className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-white/65">Floor</p>
            <p className="mt-1 text-[14px] font-bold">
              {orders.floor ? (
                <PriceTag amount={orders.floor.ethValue} currency={currencyOf(registry, NATIVE_CURRENCY)} className="[&_span]:!text-white" />
              ) : "—"}
            </p>
          </div>
          <div>
            <p className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-white/65">Volume</p>
            <p className="mt-1 text-[14px] font-bold">
              <PriceTag amount={volume ?? 0n} currency={currencyOf(registry, NATIVE_CURRENCY)} className="[&_span]:!text-white" />
            </p>
          </div>
          <div>
            <p className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-white/65">Listed</p>
            <p className="mt-1 text-[14px] font-bold">{formatCount(orders.listed)}</p>
          </div>
        </div>
      </div>
      <span className="absolute right-5 top-5 flex size-11 items-center justify-center rounded-full border border-white/25 bg-white/15 text-white backdrop-blur-md transition group-hover:bg-white/30">
        <ArrowUpRight className="size-4" />
      </span>
    </Link>
  );
}

const DAY_SECONDS = 24 * 60 * 60;
/** Same lookback tier as the collections page's 24h view, so both share one cached query. */
const DAY_SALES_LOOKBACK = salesLookback("24h");
const HOME_TOP_COLLECTIONS = 10;

// Start the 24h sale scan and latest-activity feed as soon as this route's
// chunk is parsed, so the explorer requests overlap hydration instead of
// starting after it. The table and feed hooks join these same requests.
// Explorer-only: on a local RPC chain there is nothing to warm without a client.
if (typeof window !== "undefined" && IS_MARKETPLACE_CONFIGURED && SNAPSHOTS_ENABLED) {
  void snapshots.sales().catch(() => undefined);
} else if (typeof window !== "undefined" && IS_MARKETPLACE_CONFIGURED && MARKETPLACE_INDEXER === "blockscout") {
  void fetchMarketSales(undefined, DAY_SALES_LOOKBACK).catch(() => undefined);
  void fetchActivityFeed(undefined, MARKET_FEED_SIZE).catch(() => undefined);
}

/** ETH value of a collection's sales in the last 24 hours; null when an ARIWA sale has no rate to convert it. */
type DayVolume = bigint | null;

type VolumeColumn = "day" | "total";
type VolumeSort = { column: VolumeColumn; dir: "desc" | "asc" };

/**
 * The collections table, ranked by 24h volume in ETH, largest first, with
 * ARIWA's own collection always on top. The 24h and total volume headers
 * re-sort the rest: clicking the active column flips the order, clicking the
 * other one sorts by it largest first. 24h volume comes
 * from the marketplace's sale events (a Sale-only query, not the full activity feed); total
 * volume from the contract's per-currency counters. ARIWA amounts are
 * converted to ETH at the swap pool's rate so every collection compares on one
 * unit.
 */
function TopCollections({ collections, isLoading }: { collections?: MarketCollection[]; isLoading: boolean }) {
  const activity = useMarketSales(DAY_SALES_LOOKBACK);
  const ethPerAriwa = useAriwaEthRate();
  const now = useNow(60_000);
  const [sort, setSort] = useState<VolumeSort>({ column: "day", dir: "desc" });
  const toggleSort = (column: VolumeColumn) =>
    setSort((s) => (s.column === column ? { column, dir: s.dir === "desc" ? "asc" : "desc" } : { column, dir: "desc" }));

  const enabled = useMemo(() => (collections ?? []).filter((c) => c.enabled), [collections]);
  const { registry, accepted } = useCurrencies();
  // Read here for every row at once; the featured card shares the cached queries.
  const stats = useCollectionsStats(enabled, accepted.map((c) => c.address));
  const orders = useCollectionsOrderSummaries(enabled.map((c) => c.address));
  const rowData = new Map(enabled.map((c, i) => [c.address, { orders: orders[i], stats: stats[i]?.data }]));
  const totalVolumes = new Map<string, { value: bigint | undefined; isLoading: boolean }>();
  enabled.forEach((c, i) => {
    const query = stats[i];
    let value: bigint | undefined = 0n;
    query?.data?.volumeByCurrency.forEach((amount, currency) => {
      const v = toEthValue(amount, currency as Address, ethPerAriwa);
      value = v === undefined || value === undefined ? undefined : value + v;
    });
    totalVolumes.set(c.address.toLowerCase(), { value, isLoading: query?.isLoading ?? true });
  });

  const dayVolumes = useMemo(() => {
    const since = now - DAY_SECONDS;
    const map = new Map<string, DayVolume>();
    for (const item of activity.data ?? []) {
      if (item.kind !== "sale" || item.price === undefined || !item.currency || item.timestamp < since) continue;
      const key = item.collection.toLowerCase();
      const eth = toEthValue(item.price, item.currency, ethPerAriwa);
      const current = map.get(key) ?? 0n;
      map.set(key, eth === undefined || current === null ? null : current + eth);
    }
    return map;
  }, [activity.data, ethPerAriwa, now]);

  // Unknown volumes (no ARIWA rate yet) count as zero. Stable sort: equal
  // volumes keep the registry order.
  const value = (c: MarketCollection) => {
    const key = c.address.toLowerCase();
    return (sort.column === "day" ? dayVolumes.get(key) : totalVolumes.get(key)?.value) ?? 0n;
  };
  // The home page shows the top ten; /marketplace/collections lists them all.
  // ARIWA's own collection is pinned first, so it is in the ten whatever its
  // volume and stays put when a volume column is re-sorted.
  const ranked = [...enabled]
    .sort((a, b) => {
      const pinned = comparePinned(isAriwaCollection(a), isAriwaCollection(b));
      if (pinned !== 0) return pinned;
      const va = value(a);
      const vb = value(b);
      if (va === vb) return 0;
      const desc = vb > va ? 1 : -1;
      return sort.dir === "desc" ? desc : -desc;
    })
    .slice(0, HOME_TOP_COLLECTIONS);

  return (
    <div className="ui-container mt-6 overflow-hidden rounded-[24px]">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[840px] text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-ink/[0.07] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
              <th className="w-10 px-5 py-3 font-medium">#</th>
              <th className="px-3 py-3 font-medium">Collection</th>
              <th className="px-3 py-3 font-medium">Floor</th>
              <th className="px-3 py-3 font-medium">Top offer</th>
              <SortableHeader label="24h volume" column="day" sort={sort} onSort={toggleSort} />
              <SortableHeader label="Total volume" column="total" sort={sort} onSort={toggleSort} />
              <th className="px-3 py-3 font-medium">Sales</th>
              <th className="px-3 py-3 font-medium">Listed</th>
              <th className="px-5 py-3 text-right font-medium">Owners</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-ink-mute">
                  <Loader2 className="mx-auto size-4 animate-spin" />
                </td>
              </tr>
            ) : ranked.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-[12px] text-ink-mute">No collections are trading yet.</td>
              </tr>
            ) : (
              ranked.map((collection, index) => (
                <CollectionRow
                  key={collection.address}
                  collection={collection}
                  orders={rowData.get(collection.address)!.orders}
                  stats={rowData.get(collection.address)!.stats}
                  registry={registry}
                  rank={index + 1}
                  dayVolume={dayVolumes.get(collection.address.toLowerCase()) ?? 0n}
                  dayVolumeLoading={activity.isLoading}
                  totalVolume={totalVolumes.get(collection.address.toLowerCase())?.value}
                  totalVolumeLoading={totalVolumes.get(collection.address.toLowerCase())?.isLoading ?? true}
                />
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SortableHeader({
  label,
  column,
  sort,
  onSort,
}: {
  label: string;
  column: VolumeColumn;
  sort: VolumeSort;
  onSort: (column: VolumeColumn) => void;
}) {
  const active = sort.column === column;
  const desc = !active || sort.dir === "desc";
  const Icon = !active ? ArrowUpDown : desc ? ArrowDown : ArrowUp;
  return (
    <th className="px-3 py-2 font-medium" aria-sort={active ? (desc ? "descending" : "ascending") : "none"}>
      {/* A pill like the filter chips, so it reads as a control rather than a label. */}
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          "-ml-2.5 inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 uppercase tracking-[0.16em] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-iris/40",
          active
            ? "border-ink bg-ink text-cream"
            : "border-ink/10 bg-paper/60 text-ink-soft hover:border-ink/25 hover:text-ink",
        )}
        title={
          !active ? "Sort largest first" : desc ? "Largest first. Click for smallest first" : "Smallest first. Click for largest first"
        }
      >
        {label}
        <Icon className="size-3" aria-hidden />
        {active ? <span className="sr-only">{desc ? ", sorted largest first" : ", sorted smallest first"}</span> : null}
      </button>
    </th>
  );
}

function CollectionRow({
  collection,
  orders,
  stats,
  registry,
  rank,
  dayVolume,
  dayVolumeLoading,
  totalVolume,
  totalVolumeLoading,
}: {
  collection: MarketCollection;
  orders: CollectionOrderSummary;
  stats: CollectionStats | undefined;
  registry: ReturnType<typeof useCurrencies>["registry"];
  rank: number;
  dayVolume: DayVolume;
  dayVolumeLoading: boolean;
  totalVolume: bigint | undefined;
  totalVolumeLoading: boolean;
}) {
  const supply = stats?.supply;
  const eth = currencyOf(registry, NATIVE_CURRENCY);

  return (
    <tr className="border-b border-ink/[0.05] transition last:border-0 hover:bg-ink/[0.02]">
      <td className="px-5 py-3.5 font-mono text-[11px] text-ink-mute">{rank}</td>
      <td className="px-3 py-3">
        <Link href={`/marketplace/${collection.slug}`} className="flex items-center gap-3">
          <CollectionAvatar src={collection.meta.image} name={collection.meta.name} className="size-11 rounded-xl" />
          <span className="flex items-center gap-1.5 font-header text-[14px] font-extrabold tracking-[-0.02em] text-ink hover:text-iris-deep">
            {collection.meta.name}
            <VerifiedBadge meta={collection.meta} />
          </span>
        </Link>
      </td>
      <td className="px-3 py-3 font-semibold text-ink">
        {/* The floor is already picked by ETH value, ARIWA listings included. */}
        {orders.listingsLoading ? <Skeleton className="h-4 w-14" /> : orders.floor ? (
          <PriceTag amount={orders.floor.ethValue} currency={eth} />
        ) : "—"}
      </td>
      <td className="px-3 py-3 text-ink-soft">
        {orders.bestOffer ? (
          orders.bestOfferEth !== undefined ? (
            <PriceTag amount={orders.bestOfferEth} currency={eth} />
          ) : (
            <PriceTag amount={orders.bestOffer.price} currency={currencyOf(registry, orders.bestOffer.currency)} />
          )
        ) : "—"}
      </td>
      <td className="px-3 py-3 font-semibold text-ink">
        {dayVolumeLoading ? (
          <Skeleton className="h-4 w-14" />
        ) : dayVolume === null ? (
          <span className="text-ink-mute" title="The ARIWA/ETH rate is unavailable">—</span>
        ) : (
          <PriceTag amount={dayVolume} currency={eth} />
        )}
      </td>
      <td className="px-3 py-3 text-ink-soft">
        {totalVolumeLoading ? <Skeleton className="h-4 w-14" /> : totalVolume === undefined ? "—" : <PriceTag amount={totalVolume} currency={eth} />}
      </td>
      <td className="px-3 py-3 tabular-nums text-ink-soft">{formatCount(stats?.sales)}</td>
      <td className="px-3 py-3 tabular-nums text-ink-soft">
        {formatCount(orders.listed)}
        {supply ? <span className="ml-1 text-[10.5px] text-ink-mute">({((orders.listed / supply) * 100).toFixed(1)}%)</span> : null}
      </td>
      <td className="px-5 py-3 text-right tabular-nums text-ink-soft">{formatCount(stats?.owners)}</td>
    </tr>
  );
}

function FreshListings({ collection }: { collection: MarketCollection }) {
  const { address } = useAccount();
  const { registry } = useCurrencies();
  // A whole order book, for a section below the fold: read it on approach.
  const { ref, near } = useNearViewport("200px 0px");
  const manifest = useCollectionManifest(collection);
  const listings = useCollectionListings(collection.address, { enabled: near });
  const loading = !near || listings.isLoading;
  const fresh = useMemo(
    () => [...listings.listings].sort((a, b) => b.createdAt - a.createdAt).slice(0, 10),
    [listings.listings],
  );

  if (!loading && fresh.length === 0) return null;

  return (
    <section ref={ref}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Just listed</p>
          <h2 className="display mt-3 text-[clamp(1.8rem,3.4vw,2.6rem)] text-ink">Fresh on the shelf</h2>
        </div>
        <Link href={`/marketplace/${collection.slug}`} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-iris-deep hover:underline">
          View all <ArrowRight className="size-3.5" />
        </Link>
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {(loading && fresh.length === 0) || (collection.meta.manifest && manifest.isLoading)
          ? Array.from({ length: 5 }).map((_, i) => <NftCardSkeleton key={i} />)
          : fresh.map((listing) => (
              <NftCard
                key={listing.id.toString()}
                collection={collection}
                tokenId={listing.tokenId}
                meta={manifest.data ? manifestTokenMeta(collection, manifest.data, listing.tokenId) : undefined}
                manifest={manifest.data}
                manifestFailed={manifest.isError}
                listing={listing}
                registry={registry}
                viewer={address}
              />
            ))}
      </div>
    </section>
  );
}

function RecentSales({ collections }: { collections: MarketCollection[] }) {
  const { registry } = useCurrencies();
  const activity = useActivityFeed(MARKET_FEED_SIZE);
  const byAddress = useMemo(() => new Map(collections.map((c) => [c.address.toLowerCase(), c])), [collections]);
  const items = (activity.data ?? []).filter((a) => a.kind === "sale" || a.kind === "listing").slice(0, MARKET_FEED_SIZE);

  return (
    <div className="ui-container flex h-full min-h-[420px] flex-col rounded-[30px] p-6 sm:p-7">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="eyebrow">Live</p>
          <h2 className="mt-3 font-header text-2xl font-extrabold tracking-[-0.03em] text-ink">Latest activity</h2>
        </div>
        <Link
          href="/marketplace/activity"
          className="inline-flex shrink-0 items-center gap-1.5 pt-1 text-[12px] font-semibold text-iris-deep transition hover:underline"
        >
          View all
          <ArrowRight className="size-3.5" />
        </Link>
      </div>
      {activity.isLoading ? (
        <div className="mt-6 space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
      ) : items.length === 0 ? (
        <p className="mt-8 text-center text-[12px] text-ink-mute">No trades yet. The first sale will show up here.</p>
      ) : (
        <ul className="-mr-1 mt-5 max-h-[288px] divide-y divide-ink/[0.06] overflow-y-auto pr-1">
          {items.map((item) => (
            <ActivityRow key={item.key} item={item} collection={byAddress.get(item.collection.toLowerCase())} registry={registry} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ActivityRow({
  item,
  collection,
  registry,
}: {
  item: ActivityItem;
  collection?: MarketCollection;
  registry: ReturnType<typeof useCurrencies>["registry"];
}) {
  const manifest = useCollectionManifest(collection);
  const { meta } = useTokenMeta(collection, item.tokenId ?? undefined, manifest.data, manifest.isError);
  const now = useNow();
  if (!collection || item.tokenId === null) return null;
  return (
    <li>
      <Link prefetch={false} href={`/marketplace/${collection.slug}/${item.tokenId}`} className="flex items-center gap-3 py-2.5 transition hover:opacity-80">
        <NftImage sources={[meta?.thumbnail, meta?.image]} alt="" className="size-11 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12.5px] font-semibold text-ink">{meta?.name ?? `${collection.meta.name} #${item.tokenId}`}</p>
          <p className="text-[10.5px] text-ink-mute">{item.kind === "sale" ? "Sold" : "Listed"} · {timeAgo(item.timestamp, now)}</p>
        </div>
        {item.price !== undefined && item.currency && (
          <PriceTag amount={item.price} currency={currencyOf(registry, item.currency)} className="text-[12.5px] font-bold text-ink" />
        )}
      </Link>
    </li>
  );
}
