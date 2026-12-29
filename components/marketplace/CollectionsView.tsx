"use client";

import { memo, useMemo, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import type { Address } from "viem";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Flame,
  LayoutGrid,
  List,
  Loader2,
  Rocket,
  Search,
  Star,
  Trophy,
  X,
} from "lucide-react";
import { IS_MARKETPLACE_CONFIGURED, MARKETPLACE_INDEXER, NATIVE_CURRENCY, isAriwaCollection } from "@/lib/marketplace/config";
import { cn } from "@/lib/utils/cn";
import { formatAmount, formatCount } from "@/lib/marketplace/format";
import {
  currencyOf,
  toEthValue,
  useAriwaEthRate,
  useCurrencies,
  useMarketCollections,
  useNow,
} from "@/lib/marketplace/hooks/collections";
import { useCollectionsOrderSummaries, type CollectionOrderSummary } from "@/lib/marketplace/hooks/orders";
import { useCollectionsStats } from "@/lib/marketplace/hooks/tokens";
import { useMarketSales } from "@/lib/marketplace/hooks/activity";
import { fetchMarketSales } from "@/lib/marketplace/activity";
import { SNAPSHOTS_ENABLED, snapshots } from "@/lib/marketplace/snapshot-client";
import {
  RANKING_PERIODS,
  TREND_BUCKETS,
  compareRanked,
  comparePinned,
  emptyPeriodStats,
  formatChange,
  periodStats,
  periodWindow,
  salesLookback,
  volumeChange,
  type RankingPeriod,
  type SaleEvent,
} from "@/lib/marketplace/rankings";
import { useWatchlist } from "@/lib/marketplace/watchlist";
import type { CurrencyInfo, MarketCollection } from "@/lib/marketplace/types";
import { CollectionBanner } from "./CollectionHeader";
import { CollectionAvatar, EmptyState, Pagination, PriceTag, Segmented, Skeleton, VerifiedBadge } from "./ui";

type Tab = "top" | "trending" | "watchlist";
type SortKey = "floor" | "offer" | "volume" | "change" | "sales" | "owners" | "listed";
type Sort = { key: SortKey; dir: "asc" | "desc" };
type View = "table" | "grid";

const PAGE_SIZE = 50;

// Warm the default 24h tier as soon as the chunk is parsed, so the explorer's
// block lookup overlaps hydration; the hook joins this same request.
if (typeof window !== "undefined" && IS_MARKETPLACE_CONFIGURED && SNAPSHOTS_ENABLED) {
  void snapshots.sales().catch(() => undefined);
} else if (typeof window !== "undefined" && IS_MARKETPLACE_CONFIGURED && MARKETPLACE_INDEXER === "blockscout") {
  void fetchMarketSales(undefined, salesLookback("24h")).catch(() => undefined);
}

// Nothing to subscribe to: the snapshot only differs between server and client.
const subscribeNothing = () => () => {};

const TABS: { id: Tab; label: string; icon: typeof Trophy; blurb: string }[] = [
  { id: "top", label: "Top", icon: Trophy, blurb: "GIWA collections ranked by trading volume." },
  { id: "trending", label: "Trending", icon: Flame, blurb: "Collections with the most sales right now." },
  { id: "watchlist", label: "Watchlist", icon: Star, blurb: "Collections you starred, saved in this browser." },
];

/** Each tab's default ranking; clicking a column header overrides it until the tab changes. */
const TAB_SORT: Record<Tab, Sort> = {
  top: { key: "volume", dir: "desc" },
  trending: { key: "sales", dir: "desc" },
  watchlist: { key: "volume", dir: "desc" },
};

interface CollectionRanking {
  collection: MarketCollection;
  /** Position in the registry: the last tie-breaker, so equal rows keep a stable order. */
  order: number;
  orders: CollectionOrderSummary;
  /** Period volume in wei; null when it is unknown (no ARIWA rate, or GIWA did not answer). */
  volume: bigint | null;
  volumeLoading: boolean;
  /** Percent change against the previous period. */
  change: number | null;
  sales: number | undefined;
  owners?: number;
  supply?: number;
  statsLoading: boolean;
  trend: bigint[];
}

/**
 * One row of numbers per collection for the selected period. Period volume,
 * sales and the trend come from the marketplace's sale events; "All" volume
 * and sales come from the contract's own counters, which never miss a sale.
 * ARIWA amounts are converted to ETH at the swap pool's rate so every
 * collection compares on one unit.
 */
function useCollectionRankings(collections: MarketCollection[], period: RankingPeriod) {
  const { accepted } = useCurrencies();
  const stats = useCollectionsStats(collections, accepted.map((c) => c.address));
  const orders = useCollectionsOrderSummaries(collections.map((c) => c.address));
  // Only the sales the period (and the one before it) needs: one small query,
  // shared between periods in the same tier and with the home page's 24h column.
  const activity = useMarketSales(salesLookback(period));
  const ethPerAriwa = useAriwaEthRate();
  const now = useNow(60_000);

  const sales = useMemo(
    () =>
      (activity.data ?? []).flatMap((item): SaleEvent[] =>
        item.kind === "sale" && item.price !== undefined && item.currency
          ? [{ collection: item.collection, timestamp: item.timestamp, price: item.price, currency: item.currency, count: item.count }]
          : [],
      ),
    [activity.data],
  );
  const byCollection = useMemo(
    () => periodStats(sales, period, now, (price, currency) => toEthValue(price, currency as Address, ethPerAriwa)),
    [sales, period, now, ethPerAriwa],
  );
  const trendWindow = useMemo(() => periodWindow(period, now, sales), [period, now, sales]);
  const activityFailed = activity.isError && !activity.data;

  const rows = collections.map((collection, i): CollectionRanking => {
    const query = stats[i];
    const s = query?.data;
    const p = byCollection.get(collection.address.toLowerCase()) ?? emptyPeriodStats(period);

    let volume: bigint | null;
    let salesCount: number | undefined;
    let volumeLoading: boolean;
    if (period === "all") {
      volumeLoading = query?.isLoading ?? true;
      let total: bigint | null = s ? 0n : null;
      s?.volumeByCurrency.forEach((amount, currency) => {
        const v = toEthValue(amount, currency as Address, ethPerAriwa);
        total = v === undefined || total === null ? null : total + v;
      });
      volume = total;
      salesCount = s?.sales;
    } else {
      volumeLoading = activity.isLoading;
      volume = activityFailed ? null : p.volume;
      salesCount = activityFailed ? undefined : p.sales;
    }

    return {
      collection,
      order: i,
      orders: orders[i],
      volume,
      volumeLoading,
      change: activityFailed ? null : volumeChange(p.volume, p.previousVolume),
      sales: salesCount,
      owners: s?.owners,
      supply: s?.supply ?? collection.meta.supply,
      statsLoading: query?.isLoading ?? true,
      trend: p.trend,
    };
  });

  return { rows, trendWindow, activityLoading: activity.isLoading };
}

function sortValue(row: CollectionRanking, key: SortKey) {
  switch (key) {
    case "floor":
      return row.orders.floor?.ethValue;
    case "offer":
      return row.orders.bestOfferEth;
    case "volume":
      return row.volume;
    case "change":
      return row.change;
    case "sales":
      return row.sales;
    case "owners":
      return row.owners;
    case "listed":
      return row.orders.listed;
  }
}

export function CollectionsView() {
  const router = useRouter();
  const { data: collections, isLoading, isError, refetch } = useMarketCollections();
  const { registry } = useCurrencies();
  const eth = currencyOf(registry, NATIVE_CURRENCY);

  const [tab, setTab] = useState<Tab>("top");
  const [period, setPeriod] = useState<RankingPeriod>("24h");
  const [sort, setSort] = useState<Sort>(TAB_SORT.top);
  const [view, setView] = useState<View>("table");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  // The watchlist lives in localStorage: read it only after hydration so the
  // prerendered shell and the first client render agree.
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const watchedRaw = useWatchlist((s) => s.addresses);
  const toggleWatch = useWatchlist((s) => s.toggle);
  const watched = useMemo(() => new Set(hydrated ? watchedRaw : []), [hydrated, watchedRaw]);

  const enabled = useMemo(() => (collections ?? []).filter((c) => c.enabled), [collections]);
  const { rows, trendWindow, activityLoading } = useCollectionRankings(enabled, period);

  // There is no previous period to compare "All" with.
  const effectiveSort: Sort = period === "all" && sort.key === "change" ? TAB_SORT[tab] : sort;

  const query = search.trim().toLowerCase();
  const visible = rows
    .filter((row) => tab !== "watchlist" || watched.has(row.collection.address.toLowerCase()))
    .filter(
      (row) =>
        !query ||
        row.collection.meta.name.toLowerCase().includes(query) ||
        row.collection.slug.includes(query) ||
        row.collection.address.toLowerCase() === query,
    )
    .sort(
      (a, b) =>
        // ARIWA's own collection stays first, whatever the tab, column or direction.
        comparePinned(isAriwaCollection(a.collection), isAriwaCollection(b.collection)) ||
        compareRanked(sortValue(a, effectiveSort.key), sortValue(b, effectiveSort.key), effectiveSort.dir) ||
        compareRanked(a.volume, b.volume, "desc") ||
        a.order - b.order,
    );

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageRows = visible.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const periodInfo = RANKING_PERIODS.find((p) => p.id === period)!;

  const changeTab = (next: Tab) => {
    setTab(next);
    setSort(TAB_SORT[next]);
    setPage(0);
  };
  const changeSort = (key: SortKey) => {
    setSort((s) =>
      effectiveSort.key === key ? { key, dir: effectiveSort.dir === "desc" ? "asc" : "desc" } : { ...s, key, dir: "desc" },
    );
    setPage(0);
  };
  const open = (slug: string, event: MouseEvent) => {
    const href = `/marketplace/${slug}`;
    if (event.metaKey || event.ctrlKey) window.open(href, "_blank", "noopener");
    else router.push(href);
  };

  if (!IS_MARKETPLACE_CONFIGURED) {
    return (
      <div className="page-shell">
        <EmptyState title="The marketplace is not configured" body="Set NEXT_PUBLIC_MARKETPLACE_ADDRESS after deploying AriwaMarketplace." />
      </div>
    );
  }

  const activeTab = TABS.find((t) => t.id === tab)!;

  return (
    <div className="page-shell !pt-6 sm:!pt-8">
      <nav aria-label="Breadcrumb" className="mb-6 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-mute">
        <Link href="/marketplace" className="inline-flex items-center gap-1 hover:text-ink">
          <ArrowLeft className="size-3.5" /> Marketplace
        </Link>
        <ChevronRight className="size-3" />
        <span className="text-ink">Collections</span>
      </nav>

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Marketplace</p>
          <h1 className="display mt-4 text-[clamp(2.2rem,5vw,3.4rem)] text-ink">Collections</h1>
          <p className="mt-2 text-[13px] text-ink-soft">{activeTab.blurb}</p>
        </div>
        <Link href="/marketplace/request" className="btn-soft h-10! px-4! text-[12px]!">
          <Rocket className="size-3.5" />
          List your collection
        </Link>
      </header>

      {/* Toolbar: ranking tabs, search, period and layout, in one row on desktop. */}
      <div className="mt-8 flex flex-wrap items-center gap-2.5">
        <div role="tablist" aria-label="Ranking" className="flex gap-0.5 rounded-full border border-ink/10 bg-paper/60 p-1">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = id === tab;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => changeTab(id)}
                className={cn(
                  "inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold transition",
                  active ? "bg-ink text-cream" : "text-ink-mute hover:text-ink",
                )}
              >
                <Icon className={cn("size-3.5", id === "watchlist" && active && "fill-current")} />
                {label}
                {id === "watchlist" && hydrated && watched.size > 0 && (
                  <span className={cn("font-mono text-[9.5px] tabular-nums", active ? "text-cream/70" : "text-ink-faint")}>
                    {watched.size}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="relative order-last min-w-[200px] flex-1 basis-full sm:order-none sm:basis-auto">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-ink-mute" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
            placeholder="Search collections"
            aria-label="Search collections"
            className="field h-11 !min-h-11 !rounded-full !pl-11 !pr-10"
          />
          {search && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setSearch("")}
              className="absolute right-3 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-ink-mute hover:bg-ink/[0.06] hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <Segmented
          label="Time period"
          options={RANKING_PERIODS.map((p) => ({ id: p.id, label: p.label }))}
          value={period}
          onChange={(next) => {
            setPeriod(next);
            setPage(0);
          }}
        />

        <div className="flex items-center rounded-full border border-ink/10 bg-paper/60 p-1">
          {(
            [
              { id: "table", label: "Table view", icon: List },
              { id: "grid", label: "Grid view", icon: LayoutGrid },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className={cn(
                "flex size-9 items-center justify-center rounded-full transition",
                view === id ? "bg-ink text-cream" : "text-ink-mute hover:text-ink",
              )}
            >
              <Icon className="size-4" />
            </button>
          ))}
        </div>
      </div>

      <p className="mt-4 flex items-center gap-1.5 text-[11.5px] text-ink-mute">
        {isLoading || (period !== "all" && activityLoading) ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <span className="live-dot !size-1.5" />
        )}
        {isLoading ? "Loading collections…" : `${formatCount(visible.length)} ${visible.length === 1 ? "collection" : "collections"}`}
      </p>

      <div className="mt-3">
        {isError && !collections ? (
          <EmptyState
            title="GIWA did not answer"
            body="The collection list could not be loaded. Try again in a moment."
            action={
              <button type="button" onClick={() => refetch()} className="btn-soft h-10! px-4! text-[12px]!">
                Try again
              </button>
            }
          />
        ) : !isLoading && visible.length === 0 ? (
          <NoResults tab={tab} query={search.trim()} onBrowse={() => changeTab("top")} onClear={() => setSearch("")} />
        ) : view === "table" ? (
          <RankingTable
            rows={pageRows}
            rankOffset={currentPage * PAGE_SIZE}
            loading={isLoading}
            period={period}
            periodLabel={periodInfo.label}
            trendWindow={trendWindow}
            sort={effectiveSort}
            onSort={changeSort}
            eth={eth}
            registry={registry}
            watched={watched}
            onToggleWatch={toggleWatch}
            onOpen={open}
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {isLoading
              ? Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-[290px] rounded-[24px]" />)
              : pageRows.map((row, i) => (
                  <CollectionCard
                    key={row.collection.address}
                    row={row}
                    rank={currentPage * PAGE_SIZE + i + 1}
                    period={period}
                    periodLabel={periodInfo.label}
                    eth={eth}
                    starred={watched.has(row.collection.address.toLowerCase())}
                    onToggleWatch={() => toggleWatch(row.collection.address)}
                  />
                ))}
          </div>
        )}
      </div>

      <Pagination
        page={currentPage}
        pageCount={pageCount}
        onChange={(next) => {
          setPage(next);
          globalThis.scrollTo?.({ top: 0, behavior: "smooth" });
        }}
        className="mt-8"
      />

      <p className="mt-6 text-[11px] leading-5 text-ink-mute">
        Volume, sales and the trend cover the selected period; change compares its volume with the period before. All
        prices in ETH: ARIWA amounts are converted at the live pool rate.
      </p>
    </div>
  );
}

function NoResults({
  tab,
  query,
  onBrowse,
  onClear,
}: {
  tab: Tab;
  query: string;
  onBrowse: () => void;
  onClear: () => void;
}) {
  if (query) {
    return (
      <EmptyState
        icon={<Search className="size-5" />}
        title="No collections match"
        body={`Nothing is called “${query}”. Try another name, or paste a contract address.`}
        action={
          <button type="button" onClick={onClear} className="btn-soft h-10! px-4! text-[12px]!">
            Clear search
          </button>
        }
      />
    );
  }
  if (tab === "watchlist") {
    return (
      <EmptyState
        icon={<Star className="size-5" />}
        title="Your watchlist is empty"
        body="Star a collection to keep it here and follow its floor and volume."
        action={
          <button type="button" onClick={onBrowse} className="btn-ink h-10! px-4! text-[12px]!">
            Browse collections
          </button>
        }
      />
    );
  }
  return <EmptyState title="No collections yet" body="Collections appear here once they are launched." />;
}

/* -------------------------------------------------------------------------- */
/* Table                                                                      */
/* -------------------------------------------------------------------------- */

function RankingTable({
  rows,
  rankOffset,
  loading,
  period,
  periodLabel,
  trendWindow,
  sort,
  onSort,
  eth,
  registry,
  watched,
  onToggleWatch,
  onOpen,
}: {
  rows: CollectionRanking[];
  rankOffset: number;
  loading: boolean;
  period: RankingPeriod;
  periodLabel: string;
  trendWindow: { start: number; length: number };
  sort: Sort;
  onSort: (key: SortKey) => void;
  eth: CurrencyInfo;
  registry: Map<string, CurrencyInfo>;
  watched: Set<string>;
  onToggleWatch: (address: string) => void;
  onOpen: (slug: string, event: MouseEvent) => void;
}) {
  const all = period === "all";
  const prefix = all ? "Total" : periodLabel;
  const columns = all ? 9 : 10;
  const header = { sort, onSort };

  return (
    <div className="ui-container overflow-hidden rounded-[24px]">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1040px] bg-paper text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-ink/[0.07] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
              <th scope="col" className="sticky left-0 z-[1] bg-paper py-3 pl-3 pr-3 font-medium">
                <span className="flex items-center gap-2">
                  <span className="w-8" aria-hidden />
                  <span className="w-6 text-center">#</span>
                  <span className="ml-1">Collection</span>
                </span>
              </th>
              <SortHeader {...header} label="Floor" sortKey="floor" />
              <SortHeader {...header} label="Top offer" sortKey="offer" />
              <SortHeader {...header} label={`${prefix} volume`} sortKey="volume" />
              {!all && <SortHeader {...header} label={`${periodLabel} change`} sortKey="change" />}
              <SortHeader {...header} label={`${prefix} sales`} sortKey="sales" />
              <SortHeader {...header} label="Owners" sortKey="owners" />
              <SortHeader {...header} label="Listed" sortKey="listed" />
              <th scope="col" className="py-3 pl-3 pr-5 text-right font-medium">
                {all ? "All-time trend" : `${periodLabel} trend`}
              </th>
            </tr>
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b border-ink/[0.05] last:border-0">
                    <td className="py-3 pl-3 pr-3">
                      <span className="flex items-center gap-2">
                        <span className="w-8" />
                        <Skeleton className="h-3 w-5" />
                        <Skeleton className="ml-2 size-11 rounded-xl" />
                        <Skeleton className="ml-1 h-4 w-28" />
                      </span>
                    </td>
                    {Array.from({ length: columns - 1 }).map((_, j) => (
                      <td key={j} className="px-3 py-3">
                        <Skeleton className="ml-auto h-4 w-14" />
                      </td>
                    ))}
                  </tr>
                ))
              : rows.map((row, i) => (
                  <RankingRow
                    key={row.collection.address}
                    row={row}
                    rank={rankOffset + i + 1}
                    all={all}
                    periodLabel={periodLabel}
                    trendWindow={trendWindow}
                    eth={eth}
                    registry={registry}
                    starred={watched.has(row.collection.address.toLowerCase())}
                    onToggleWatch={() => onToggleWatch(row.collection.address)}
                    onOpen={onOpen}
                  />
                ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  sort: Sort;
  onSort: (key: SortKey) => void;
}) {
  const active = sort.key === sortKey;
  const desc = !active || sort.dir === "desc";
  const Icon = !active ? ArrowUpDown : desc ? ArrowDown : ArrowUp;
  return (
    <th scope="col" className="px-3 py-3 text-right font-medium" aria-sort={active ? (desc ? "descending" : "ascending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        title={!active ? "Sort highest first" : desc ? "Highest first. Click for lowest first" : "Lowest first. Click for highest first"}
        className={cn(
          "group/sort inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded uppercase tracking-[0.16em] transition hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-iris/40",
          active && "text-ink",
        )}
      >
        <Icon
          aria-hidden
          className={cn(
            "size-3 transition",
            active ? "text-iris" : "opacity-0 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100",
          )}
        />
        {label}
        {active ? <span className="sr-only">{desc ? ", sorted highest first" : ", sorted lowest first"}</span> : null}
      </button>
    </th>
  );
}

function RankingRow({
  row,
  rank,
  all,
  periodLabel,
  trendWindow,
  eth,
  registry,
  starred,
  onToggleWatch,
  onOpen,
}: {
  row: CollectionRanking;
  rank: number;
  all: boolean;
  periodLabel: string;
  trendWindow: { start: number; length: number };
  eth: CurrencyInfo;
  registry: Map<string, CurrencyInfo>;
  starred: boolean;
  onToggleWatch: () => void;
  onOpen: (slug: string, event: MouseEvent) => void;
}) {
  const { collection, orders } = row;
  const href = `/marketplace/${collection.slug}`;

  return (
    <tr
      // The whole row opens the collection, as on other NFT marketplaces; the
      // name stays a real link for keyboards, screen readers and new tabs.
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("a, button")) return;
        onOpen(collection.slug, event);
      }}
      className="group cursor-pointer border-b border-ink/[0.05] transition-colors last:border-0 hover:bg-cream-2"
    >
      <td className="sticky left-0 z-[1] bg-paper py-2.5 pl-3 pr-3 transition-colors group-hover:bg-cream-2">
        <span className="flex items-center gap-2">
          <StarButton active={starred} name={collection.meta.name} onToggle={onToggleWatch} />
          <span className="w-6 text-center font-mono text-[11px] tabular-nums text-ink-mute">{rank}</span>
          <Link href={href} className="ml-1 flex min-w-0 items-center gap-3">
            <CollectionAvatar src={collection.meta.image} name={collection.meta.name} className="size-11 rounded-xl" />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 font-header text-[14px] font-extrabold tracking-[-0.02em] text-ink transition group-hover:text-iris-deep">
                <span className="max-w-[200px] truncate">{collection.meta.name}</span>
                <VerifiedBadge meta={collection.meta} />
              </span>
              <span className="block font-mono text-[10px] tracking-[0.04em] text-ink-mute">
                {row.supply !== undefined ? `${formatCount(row.supply)} items` : row.statsLoading ? "…" : "—"}
              </span>
            </span>
          </Link>
        </span>
      </td>

      <td className="px-3 py-3 text-right font-semibold text-ink">
        {orders.listingsLoading ? (
          <Skeleton className="ml-auto h-4 w-16" />
        ) : orders.floor ? (
          <PriceTag amount={orders.floor.ethValue} currency={eth} />
        ) : (
          <span className="text-ink-mute">—</span>
        )}
      </td>

      <td className="px-3 py-3 text-right text-ink-soft">
        {orders.offersLoading ? (
          <Skeleton className="ml-auto h-4 w-16" />
        ) : orders.bestOffer ? (
          orders.bestOfferEth !== undefined ? (
            <PriceTag amount={orders.bestOfferEth} currency={eth} />
          ) : (
            <PriceTag amount={orders.bestOffer.price} currency={currencyOf(registry, orders.bestOffer.currency)} />
          )
        ) : (
          <span className="text-ink-mute">—</span>
        )}
      </td>

      <td className="px-3 py-3 text-right font-semibold text-ink">
        <VolumeValue row={row} eth={eth} />
      </td>

      {!all && (
        <td className="px-3 py-3 text-right">
          {row.volumeLoading ? <Skeleton className="ml-auto h-4 w-12" /> : <ChangeValue change={row.change} />}
        </td>
      )}

      <td className="px-3 py-3 text-right tabular-nums text-ink-soft">
        {row.volumeLoading ? <Skeleton className="ml-auto h-4 w-8" /> : formatCount(row.sales)}
      </td>

      <td className="px-3 py-3 text-right tabular-nums text-ink-soft">
        {row.statsLoading ? <Skeleton className="ml-auto h-4 w-10" /> : formatCount(row.owners)}
      </td>

      <td className="px-3 py-3 text-right tabular-nums text-ink-soft">
        {orders.listingsLoading ? (
          <Skeleton className="ml-auto h-4 w-12" />
        ) : (
          <>
            {formatCount(orders.listed)}
            {row.supply ? (
              <span className="ml-1 text-[10.5px] text-ink-mute">({((orders.listed / row.supply) * 100).toFixed(1)}%)</span>
            ) : null}
          </>
        )}
      </td>

      <td className="py-3 pl-3 pr-5">
        {row.volumeLoading && !all ? (
          <Skeleton className="ml-auto h-7 w-[118px]" />
        ) : (
          <TrendBars values={row.trend} trendWindow={trendWindow} periodLabel={all ? "all time" : `the last ${periodLabel}`} />
        )}
      </td>
    </tr>
  );
}

function VolumeValue({ row, eth }: { row: CollectionRanking; eth: CurrencyInfo }) {
  if (row.volumeLoading) return <Skeleton className="ml-auto h-4 w-16" />;
  if (row.volume === null) {
    return (
      <span className="text-ink-mute" title="The ARIWA/ETH rate or GIWA's sale history is unavailable">
        —
      </span>
    );
  }
  return <PriceTag amount={row.volume} currency={eth} />;
}

function ChangeValue({ change, className }: { change: number | null; className?: string }) {
  if (change === null) return <span className={cn("text-ink-mute", className)}>—</span>;
  const up = change > 0;
  const down = change < 0;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span
      className={cn(
        "inline-flex items-center justify-end gap-0.5 font-semibold tabular-nums",
        up ? "text-success-ink" : down ? "text-danger-ink" : "text-ink-mute",
        className,
      )}
    >
      {(up || down) && <Icon aria-hidden className="size-3" />}
      {formatChange(change)}
    </span>
  );
}

function StarButton({
  active,
  name,
  onToggle,
  className,
}: {
  active: boolean;
  name: string;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={active ? `Remove ${name} from your watchlist` : `Add ${name} to your watchlist`}
      title={active ? "Remove from watchlist" : "Add to watchlist"}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full transition hover:bg-ink/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-iris/40",
        active ? "text-iris" : "text-ink-faint hover:text-ink",
        className,
      )}
    >
      <Star className={cn("size-4", active && "fill-current")} />
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* Trend sparkline                                                            */
/* -------------------------------------------------------------------------- */

const BAR_WIDTH = 3;
const BAR_GAP = 2;
const TREND_HEIGHT = 28;
const TREND_WIDTH = TREND_BUCKETS * (BAR_WIDTH + BAR_GAP) - BAR_GAP;

function trendTime(seconds: number, withDate: boolean) {
  return new Date(seconds * 1000).toLocaleString("en-US", {
    ...(withDate ? { month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Volume per slice of the period as thin bars, scaled to the row's own peak so
 * the shape reads even for small collections. The newest slice is in full
 * iris; hovering a slice names its time range and volume.
 */
const TrendBars = memo(function TrendBars({
  values,
  trendWindow,
  periodLabel,
}: {
  values: bigint[];
  trendWindow: { start: number; length: number };
  periodLabel: string;
}) {
  const max = values.reduce((m, v) => (v > m ? v : m), 0n);
  const total = values.reduce((sum, v) => sum + v, 0n);
  const slice = trendWindow.length / values.length;
  const withDate = trendWindow.length > 24 * 60 * 60;
  const plot = TREND_HEIGHT - 1;
  const label = total === 0n ? `No sales in ${periodLabel}` : `Volume over ${periodLabel}: ${formatAmount(total)} ETH`;

  return (
    <svg
      viewBox={`0 0 ${TREND_WIDTH} ${TREND_HEIGHT}`}
      width={TREND_WIDTH}
      height={TREND_HEIGHT}
      role="img"
      aria-label={label}
      className="ml-auto block"
    >
      <line x1={0} x2={TREND_WIDTH} y1={TREND_HEIGHT - 0.5} y2={TREND_HEIGHT - 0.5} className="stroke-ink/10" strokeWidth={1} />
      {values.map((value, i) => {
        const height = value === 0n || max === 0n ? 0 : Math.max(2, (Number((value * 1000n) / max) / 1000) * plot);
        const x = i * (BAR_WIDTH + BAR_GAP);
        const from = trendWindow.start + i * slice;
        return (
          <g key={i}>
            <title>{`${trendTime(from, withDate)} – ${trendTime(from + slice, withDate)}: ${formatAmount(value)} ETH`}</title>
            <rect x={x - BAR_GAP / 2} y={0} width={BAR_WIDTH + BAR_GAP} height={TREND_HEIGHT} fill="transparent" />
            {height > 0 && (
              <rect
                x={x}
                y={plot - height}
                width={BAR_WIDTH}
                height={height}
                rx={1}
                className={i === values.length - 1 ? "fill-iris" : "fill-iris/50"}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
});

/* -------------------------------------------------------------------------- */
/* Grid                                                                       */
/* -------------------------------------------------------------------------- */

function CollectionCard({
  row,
  rank,
  period,
  periodLabel,
  eth,
  starred,
  onToggleWatch,
}: {
  row: CollectionRanking;
  rank: number;
  period: RankingPeriod;
  periodLabel: string;
  eth: CurrencyInfo;
  starred: boolean;
  onToggleWatch: () => void;
}) {
  const { collection, orders } = row;
  const all = period === "all";

  return (
    <div className="group relative">
      <Link
        href={`/marketplace/${collection.slug}`}
        className="ui-container block overflow-hidden rounded-[24px] transition duration-300 hover:-translate-y-0.5 hover:shadow-[0_30px_60px_-40px_rgba(39,33,50,0.7)]"
      >
        <CollectionBanner collection={collection} className="h-32 transition duration-700 group-hover:scale-[1.03]" />
        <div className="relative px-4 pb-4">
          <CollectionAvatar
            src={collection.meta.image}
            name={collection.meta.name}
            className="-mt-8 size-16 rounded-2xl border-4 border-paper"
          />
          <p className="mt-2 flex items-center gap-1.5 font-header text-[16px] font-extrabold tracking-[-0.03em] text-ink">
            <span className="truncate">{collection.meta.name}</span>
            <VerifiedBadge meta={collection.meta} />
          </p>
          <p className="font-mono text-[10px] tracking-[0.04em] text-ink-mute">
            {formatCount(row.supply)} items · {formatCount(row.owners)} owners
          </p>
          <dl className="mt-4 grid grid-cols-3 gap-2 rounded-2xl border border-ink/[0.06] bg-cream-2/60 p-3">
            <CardStat label="Floor">
              {orders.listingsLoading ? (
                <Skeleton className="h-4 w-12" />
              ) : orders.floor ? (
                <PriceTag amount={orders.floor.ethValue} currency={eth} symbol={false} />
              ) : (
                "—"
              )}
            </CardStat>
            <CardStat label={all ? "Volume" : `${periodLabel} vol`}>
              {row.volumeLoading ? (
                <Skeleton className="h-4 w-12" />
              ) : row.volume === null ? (
                "—"
              ) : (
                <PriceTag amount={row.volume} currency={eth} symbol={false} />
              )}
            </CardStat>
            {all ? (
              <CardStat label="Sales">{row.volumeLoading ? <Skeleton className="h-4 w-8" /> : formatCount(row.sales)}</CardStat>
            ) : (
              <CardStat label="Change">
                {row.volumeLoading ? <Skeleton className="h-4 w-10" /> : <ChangeValue change={row.change} className="justify-start" />}
              </CardStat>
            )}
          </dl>
        </div>
      </Link>
      <span className="pointer-events-none absolute left-3 top-3 rounded-full border border-white/25 bg-[#1d1826]/45 px-2.5 py-1 font-mono text-[10px] tabular-nums text-white backdrop-blur-md">
        #{rank}
      </span>
      <StarButton
        active={starred}
        name={collection.meta.name}
        onToggle={onToggleWatch}
        className={cn(
          "absolute right-3 top-3 border border-white/25 bg-[#1d1826]/45 backdrop-blur-md hover:bg-[#1d1826]/65",
          starred ? "text-white [&_svg]:fill-white" : "text-white/80 hover:text-white",
        )}
      />
    </div>
  );
}

function CardStat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-ink-mute">{label}</dt>
      <dd className="mt-1 truncate text-[13px] font-bold text-ink">{children}</dd>
    </div>
  );
}
