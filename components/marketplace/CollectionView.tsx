"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "@/components/ui/link";
import { useAccount } from "wagmi";
import type { Address } from "viem";
import {
  ChevronDown,
  Grid2x2,
  Grid3x3,
  HandCoins,
  Layers,
  Loader2,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { NATIVE_CURRENCY } from "@/lib/marketplace/config";
import {
  formatAmount,
  formatCount,
  parseAmountInput,
  sameAddress,
  timeLeft,
} from "@/lib/marketplace/format";
import {
  currencyOf,
  toEthValue,
  useCurrencies,
  useMarketCollection,
  useMarketCollections,
} from "@/lib/marketplace/hooks/collections";
import { useCollectionListings, useCollectionOffers } from "@/lib/marketplace/hooks/orders";
import {
  manifestTokenMeta,
  useCollectionManifest,
  useCollectionStats,
  useCollectionTokenIds,
  useOwnedTokens,
} from "@/lib/marketplace/hooks/tokens";
import { useMarketActivity } from "@/lib/marketplace/hooks/activity";
import { marketStep, useMarketSyncing, useTxFlow } from "@/lib/marketplace/hooks/flow";
import { useGridColumnCount, useProgressiveReveal } from "@/lib/marketplace/hooks/reveal";
import { matchesTraits, type TraitSelection } from "@/lib/marketplace/manifest";
import { useCart } from "@/lib/marketplace/cart";
import type { MarketCollection, MarketListing, MarketOffer, TokenMeta } from "@/lib/marketplace/types";
import { ActivityTable } from "./ActivityTable";
import { CollectionHeader } from "./CollectionHeader";
import { AcceptOfferDialog, CheckoutDialog, ItemImage, OfferDialog, PickTile, toDialogItem, type DialogItem } from "./dialogs";
import { NftCard, NftCardSkeleton } from "./NftCard";
import { PointsReward } from "./PointsReward";
import { AddressLink, EmptyState, Modal, Pagination, PriceTag, Tabs } from "./ui";
import { YourItemsPanel } from "./YourItems";

type Tab = "items" | "mine" | "offers" | "activity";
type Sort = "price-asc" | "price-desc" | "recent" | "rarity" | "id";
const PAGE = 48;
const TAB_IDS: readonly Tab[] = ["items", "mine", "offers", "activity"];

/**
 * Opens a tab from `?tab=`, so links such as "View all" on the marketplace
 * home land straight on the activity feed. Render it inside a `<Suspense>`
 * boundary: `useSearchParams` must not block prerendering of the page shell.
 */
function DeepLinkedTab({ onTab }: { onTab: (tab: Tab) => void }) {
  const searchParams = useSearchParams();
  const requested = searchParams.get("tab");
  useEffect(() => {
    if (requested && TAB_IDS.includes(requested as Tab)) onTab(requested as Tab);
  }, [requested, onTab]);
  return null;
}

export function CollectionView({ param }: { param: string }) {
  const { collection, isLoading, isError } = useMarketCollection(param);
  const { data: collections } = useMarketCollections();

  if (isLoading) {
    return (
      <div className="page-shell">
        <div className="h-[300px] animate-pulse rounded-[30px] bg-ink/[0.06]" />
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => <NftCardSkeleton key={i} />)}
        </div>
      </div>
    );
  }
  if (isError || !collection) {
    return (
      <div className="page-shell">
        <EmptyState
          title={isError ? "The marketplace is unreachable" : "Collection not found"}
          body={isError ? "GIWA did not answer. Try again in a moment." : "This collection is not on the ARIWA marketplace (yet)."}
          action={<Link href="/marketplace" className="btn-ink h-11! px-5! text-[12px]!">Explore collections</Link>}
        />
      </div>
    );
  }
  return <CollectionScreen collection={collection} collections={collections ?? [collection]} />;
}

function CollectionScreen({ collection, collections }: { collection: MarketCollection; collections: MarketCollection[] }) {
  const { address } = useAccount();
  const { registry, accepted } = useCurrencies();
  const manifestQuery = useCollectionManifest(collection);
  const manifest = manifestQuery.data;
  const manifestFailed = manifestQuery.isError;
  const listings = useCollectionListings(collection.address);
  const offers = useCollectionOffers(collection.address);
  const stats = useCollectionStats(collection, accepted.map((c) => c.address));
  const [tab, setTab] = useState<Tab>("items");
  // Only scan every mint log for a supply fallback when the contract really
  // has no totalSupply(), no manifest range and no configured supply.
  const needsSupplyFallback =
    stats.data !== undefined &&
    stats.data.supply === undefined &&
    manifest?.count === undefined &&
    collection.meta.supply === undefined;
  // Same query the items grid uses (deduplicated): gives a count for
  // contracts that have no totalSupply(). Deferred until the "Your items" tab
  // is opened so the first paint does not walk the wallet's holdings.
  const tokenIds = useCollectionTokenIds(collection, manifest, manifestFailed, {
    enabled: needsSupplyFallback,
  });
  const owned = useOwnedTokens(address, [collection], { enabled: tab === "mine" });
  const [offerOpen, setOfferOpen] = useState(false);
  const [sweepOpen, setSweepOpen] = useState(false);

  const floorForDialogs = listings.floor
    ? { price: listings.floor.listing.price, currency: listings.floor.listing.currency }
    : null;
  // The viewer's open collection offer, used to load the offer dialog with its state.
  const ownCollectionOffer = useMemo(
    () => (address ? offers.offers.find((offer) => sameAddress(offer.bidder, address)) ?? null : null),
    [address, offers.offers],
  );

  return (
    <div className="page-shell !pt-6 sm:!pt-8">
      <CollectionHeader
        collection={collection}
        manifest={manifest}
        stats={stats.data}
        statsLoading={stats.isLoading}
        floor={listings.floor}
        floorByCurrency={listings.floorByCurrency}
        bestOffer={offers.best}
        listedCount={listings.listings.length}
        fallbackSupply={tokenIds.total ?? tokenIds.data?.length}
        fallbackSupplyPartial={tokenIds.total === undefined && tokenIds.hasMore}
        registry={registry}
        ethPerAriwa={listings.ethPerAriwa}
        actions={
          <>
            <button type="button" onClick={() => setOfferOpen(true)} className="btn-soft h-11! px-4! text-[12px]!" disabled={!collection.enabled}>
              <HandCoins className="size-4" />
              Make collection offer
            </button>
            <button
              type="button"
              onClick={() => setSweepOpen(true)}
              className="btn-ink h-11! px-4! text-[12px]!"
              disabled={listings.listings.filter((l) => !sameAddress(l.seller, address)).length === 0 || !collection.enabled}
            >
              <Sparkles className="size-4" />
              Sweep floor
            </button>
          </>
        }
        actionsNote={
          <>
            <PointsReward collection={collection} activity="collection_offer" variant="pill" />
            <PointsReward collection={collection} activity="sale" variant="pill" />
          </>
        }
      />

      <Suspense fallback={null}>
        <DeepLinkedTab onTab={setTab} />
      </Suspense>

      <Tabs
        className="mt-8"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "items", label: "Items" },
          { id: "mine", label: "Your items", count: address ? owned.data?.length : undefined },
          { id: "offers", label: "Offers", count: offers.offers.length },
          { id: "activity", label: "Activity" },
        ]}
      />

      <div className="mt-6">
        {tab === "items" && (
          <ItemsPanel
            collection={collection}
            manifest={manifest}
            manifestFailed={manifestFailed}
            listings={listings.listings}
            byToken={listings.byToken}
            listingsLoading={listings.isLoading}
            ethPerAriwa={listings.ethPerAriwa}
            registry={registry}
            viewer={address}
          />
        )}
        {tab === "mine" && (
          <YourItemsPanel
            collection={collection}
            viewer={address}
            owned={owned.data}
            ownedLoading={owned.isLoading}
            ownedError={owned.isError}
            floor={listings.floor}
            onMakeOffer={() => setOfferOpen(true)}
            onBrowse={() => setTab("items")}
          />
        )}
        {tab === "offers" && (
          <CollectionOffersPanel
            collection={collection}
            offers={offers.offers}
            isLoading={offers.isLoading}
            viewer={address}
            manifest={manifest}
            onMakeOffer={() => setOfferOpen(true)}
          />
        )}
        {tab === "activity" && <CollectionActivity collection={collection} collections={collections} viewer={address} />}
      </div>

      {offerOpen && (
        <OfferDialog
          open
          onClose={() => setOfferOpen(false)}
          collection={collection}
          bestOffer={offers.best}
          floor={floorForDialogs}
          existing={ownCollectionOffer}
        />
      )}
      {sweepOpen && (
        <SweepDialog
          collection={collection}
          listings={listings.listings.filter((l) => !sameAddress(l.seller, address))}
          ethPerAriwa={listings.ethPerAriwa}
          manifest={manifest}
          onClose={() => setSweepOpen(false)}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Items                                                                      */
/* -------------------------------------------------------------------------- */

function ItemsPanel({
  collection,
  manifest,
  manifestFailed,
  listings,
  byToken,
  listingsLoading,
  ethPerAriwa,
  registry,
  viewer,
}: {
  collection: MarketCollection;
  manifest: ReturnType<typeof useCollectionManifest>["data"];
  manifestFailed: boolean;
  listings: MarketListing[];
  byToken: Map<string, MarketListing>;
  listingsLoading: boolean;
  ethPerAriwa: bigint | undefined;
  registry: ReturnType<typeof useCurrencies>["registry"];
  viewer?: Address;
}) {
  const { accepted } = useCurrencies();
  const [status, setStatus] = useState<"all" | "listed">("listed");
  const [statusTouched, setStatusTouched] = useState(false);
  const [currency, setCurrency] = useState<"any" | Address>("any");
  const [minInput, setMinInput] = useState("");
  const [maxInput, setMaxInput] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("price-asc");
  const [traits, setTraits] = useState<TraitSelection>({});
  const [dense, setDense] = useState(false);
  const [page, setPage] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [buying, setBuying] = useState<{ listing: MarketListing; item: DialogItem } | null>(null);
  const gridTop = useRef<HTMLDivElement>(null);

  // Open on "Buy now", but fall back to all items once the listings query has
  // settled with nothing to sell. While listings load, stay on "Buy now" too:
  // rendering the full supply first would flash a whole page of cards and then
  // swap them for the (usually much smaller) listed set.
  const effectiveStatus = statusTouched
    ? status
    : listings.length > 0 || listingsLoading
      ? "listed"
      : "all";

  // The Buy now grid is built entirely from listings; only walk the mint log
  // / tokenByIndex path when the visitor asks for all items.
  const tokenIds = useCollectionTokenIds(collection, manifest, manifestFailed, {
    enabled: effectiveStatus === "all",
  });

  const priceUnit = currency === "any" ? currencyOf(registry, NATIVE_CURRENCY) : currencyOf(registry, currency);
  const min = minInput ? parseAmountInput(minInput, priceUnit.decimals) : null;
  const max = maxInput ? parseAmountInput(maxInput, priceUnit.decimals) : null;
  const query = search.trim().toLowerCase().replace(/^#/, "");
  const activeTraitCount = Object.values(traits).reduce((n, set) => n + set.size, 0);

  const results = useMemo(() => {
    const ids = effectiveStatus === "listed" ? listings.map((l) => l.tokenId) : tokenIds.data ?? [];
    const unique = effectiveStatus === "listed" ? [...new Set(ids.map(String))].map((s) => BigInt(s)) : ids;

    const valueOf = (listing: MarketListing | undefined) => {
      if (!listing) return undefined;
      if (currency === "any") return toEthValue(listing.price, listing.currency, ethPerAriwa);
      return sameAddress(listing.currency, currency) ? listing.price : undefined;
    };

    let list = unique.filter((id) => {
      const listing = byToken.get(id.toString());
      if (currency !== "any" && effectiveStatus === "listed" && (!listing || !sameAddress(listing.currency, currency))) return false;
      if ((min !== null || max !== null) && effectiveStatus === "listed") {
        const v = valueOf(listing);
        if (v === undefined) return false;
        if (min !== null && v < min) return false;
        if (max !== null && v > max) return false;
      }
      if (manifest && activeTraitCount > 0 && !matchesTraits(manifest, id, traits)) return false;
      if (query) {
        const name = manifest ? manifestTokenMeta(collection, manifest, id)?.name?.toLowerCase() ?? "" : "";
        if (!id.toString().startsWith(query) && !name.includes(query)) return false;
      }
      return true;
    });

    const rank = (id: bigint) => (manifest ? manifestTokenMeta(collection, manifest, id)?.rank ?? Infinity : Infinity);
    const cmpId = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
    const priced = (id: bigint) => toEthValue(byToken.get(id.toString())?.price ?? 0n, byToken.get(id.toString())?.currency ?? NATIVE_CURRENCY, ethPerAriwa);

    list = [...list].sort((a, b) => {
      const la = byToken.get(a.toString());
      const lb = byToken.get(b.toString());
      switch (sort) {
        case "price-asc":
        case "price-desc": {
          if (la && !lb) return -1;
          if (!la && lb) return 1;
          if (!la || !lb) return cmpId(a, b);
          const va = priced(a) ?? 0n;
          const vb = priced(b) ?? 0n;
          if (va === vb) return cmpId(a, b);
          return sort === "price-asc" ? (va < vb ? -1 : 1) : va > vb ? -1 : 1;
        }
        case "recent":
          if (la && !lb) return -1;
          if (!la && lb) return 1;
          if (la && lb && la.createdAt !== lb.createdAt) return lb.createdAt - la.createdAt;
          return cmpId(a, b);
        case "rarity":
          return rank(a) - rank(b) || cmpId(a, b);
        default:
          return cmpId(a, b);
      }
    });
    return list;
  }, [effectiveStatus, listings, tokenIds.data, byToken, currency, min, max, manifest, activeTraitCount, traits, query, sort, ethPerAriwa, collection]);

  // Reset paging when the result set changes shape.
  const resultKey = `${effectiveStatus}|${currency}|${minInput}|${maxInput}|${query}|${sort}|${activeTraitCount}|${JSON.stringify(Object.entries(traits).map(([k, v]) => [k, [...v]]))}`;
  const [pagedKey, setPagedKey] = useState(resultKey);
  if (pagedKey !== resultKey) {
    setPagedKey(resultKey);
    setPage(0);
  }

  // The unfiltered "all" view knows how many ids have been discovered so far.
  // When the collection's real size is unknown, keep one extra page in the
  // switcher so the visitor can ask for the next batch; that page lazily pulls
  // more ids instead of the page having loaded the whole collection up front.
  const unfiltered = !query && activeTraitCount === 0;
  const hasMoreIds = tokenIds.hasMore;
  const knownTotal =
    effectiveStatus === "all" && unfiltered
      ? Math.max(results.length, tokenIds.total ?? 0)
      : results.length;
  const pageTotal =
    effectiveStatus === "all" && unfiltered && hasMoreIds && tokenIds.total === undefined
      ? knownTotal + PAGE
      : knownTotal;
  const pageCount = Math.max(1, Math.ceil(pageTotal / PAGE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * PAGE;
  const pageItems = results.slice(pageStart, pageStart + PAGE);
  const fetchingMoreIds = tokenIds.isFetchingMore;
  const moreIdsError = tokenIds.isFetchNextPageError;
  const loadMoreIds = tokenIds.loadMore;
  const pageNeedsMore = effectiveStatus === "all" && pageStart >= results.length && hasMoreIds;

  useEffect(() => {
    if (!pageNeedsMore || fetchingMoreIds || moreIdsError) return;
    void loadMoreIds();
  }, [pageNeedsMore, fetchingMoreIds, moreIdsError, loadMoreIds]);

  // A search has to look at every id, so pull the remaining batches while the
  // visitor is typing; the grid still shows matches as soon as they arrive.
  useEffect(() => {
    if (effectiveStatus !== "all" || !query || !hasMoreIds || fetchingMoreIds || moreIdsError) return;
    void loadMoreIds();
  }, [effectiveStatus, query, hasMoreIds, fetchingMoreIds, moreIdsError, loadMoreIds]);

  // Stream the page in one row at a time. Cards below the fold stay unmounted
  // until their row's turn, so artwork requests arrive line by line instead of
  // all at once when the query resolves.
  const { gridRef, columns } = useGridColumnCount(dense ? 3 : 4, dense);
  const revealKey = `${resultKey}|${currentPage}`;
  const visibleCount = useProgressiveReveal(pageItems.length, columns, revealKey);

  const goToPage = (next: number) => {
    setPage(next);
    gridTop.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // Only wait for the first page of ids. Names, traits and pictures stream into
  // each card on their own (NftCard / NftImage show per-card loading states).
  // `isPending` also covers the id query waiting on the manifest. Once there
  // is anything to show we mount the grid and let the remaining rows reveal.
  const loading = effectiveStatus === "all" ? tokenIds.isPending : listingsLoading;
  const searchLoading = effectiveStatus === "all" && Boolean(query) && (tokenIds.hasMore || tokenIds.isFetchingMore);
  const showSkeleton =
    (loading && results.length === 0) || pageNeedsMore || (searchLoading && results.length === 0);
  const totalLabel = `${formatCount(knownTotal)}${hasMoreIds && unfiltered ? "+" : ""}`;

  const filters = (
    <FilterPanel
      status={effectiveStatus}
      onStatus={(s) => {
        setStatus(s);
        setStatusTouched(true);
      }}
      listedCount={listings.length}
      total={tokenIds.total ?? tokenIds.data?.length}
      totalPartial={tokenIds.total === undefined && tokenIds.hasMore}
      currency={currency}
      onCurrency={setCurrency}
      currencies={accepted}
      minInput={minInput}
      maxInput={maxInput}
      onMin={setMinInput}
      onMax={setMaxInput}
      unit={priceUnit.symbol}
      manifest={manifest}
      traits={traits}
      onTraits={setTraits}
    />
  );

  const onBuy = (listing: MarketListing, meta: TokenMeta | null) =>
    setBuying({
      listing,
      item: toDialogItem(collection, listing.tokenId, meta),
    });

  return (
    <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="hidden lg:block">
        <div className="sticky top-[96px] max-h-[calc(100dvh-120px)] overflow-y-auto pr-1">{filters}</div>
      </aside>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setFiltersOpen(true)} className="btn-soft h-11! px-4! text-[12px]! lg:hidden!">
            <SlidersHorizontal className="size-4" />
            Filters
            {activeTraitCount > 0 && <span className="rounded-full bg-ink px-1.5 font-mono text-[9px] text-cream">{activeTraitCount}</span>}
          </button>
          <div className="relative min-w-[180px] flex-1">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name or token ID"
              aria-label="Search items"
              className="field h-11 !min-h-11 rounded-full pr-11!"
            />
            <Search className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-ink-mute" />
          </div>
          <div className="relative">
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
              aria-label="Sort items"
              className="field h-11 !min-h-11 cursor-pointer appearance-none rounded-full pr-10 font-semibold"
            >
              <option value="price-asc">Price: low to high</option>
              <option value="price-desc">Price: high to low</option>
              <option value="recent">Recently listed</option>
              {manifest && <option value="rarity">Rarity: rarest first</option>}
              <option value="id">Token ID</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-ink-mute" />
          </div>
          <div className="hidden items-center rounded-full border border-ink/10 bg-paper/60 p-1 sm:flex">
            <button type="button" aria-label="Large grid" aria-pressed={!dense} onClick={() => setDense(false)} className={cn("flex size-9 items-center justify-center rounded-full transition", !dense ? "bg-ink text-cream" : "text-ink-mute hover:text-ink")}>
              <Grid2x2 className="size-4" />
            </button>
            <button type="button" aria-label="Compact grid" aria-pressed={dense} onClick={() => setDense(true)} className={cn("flex size-9 items-center justify-center rounded-full transition", dense ? "bg-ink text-cream" : "text-ink-mute hover:text-ink")}>
              <Grid3x3 className="size-4" />
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11.5px] text-ink-mute">
          <span className="inline-flex items-center gap-1.5">
            {loading || tokenIds.isFetchingMore || searchLoading ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <span className="live-dot !size-1.5" />
            )}
            {showSkeleton
              ? "Loading items…"
              : pageCount > 1
                ? `${formatCount(pageStart + 1)}–${formatCount(pageStart + pageItems.length)} of ${totalLabel} items`
                : `${totalLabel} ${knownTotal === 1 ? "item" : "items"}`}
          </span>
          {Object.entries(traits).flatMap(([traitIndex, values]) =>
            [...values].map((valueIndex) => (
              <button
                key={`${traitIndex}-${valueIndex}`}
                type="button"
                onClick={() =>
                  setTraits((prev) => {
                    const values = new Set(prev[Number(traitIndex)]);
                    values.delete(valueIndex);
                    return { ...prev, [Number(traitIndex)]: values } as TraitSelection;
                  })
                }
                className="inline-flex items-center gap-1 rounded-full border border-iris/25 bg-iris/[0.07] px-2.5 py-1 text-[10.5px] font-semibold text-iris-deep hover:bg-iris/[0.12]"
              >
                {manifest?.traits[Number(traitIndex)]?.type}: {manifest?.traits[Number(traitIndex)]?.values[valueIndex]}
                <X className="size-3" />
              </button>
            )),
          )}
          {activeTraitCount > 0 && (
            <button type="button" onClick={() => setTraits({})} className="font-semibold text-ink hover:text-iris-deep">
              Clear all
            </button>
          )}
        </div>

        <div ref={gridTop} className="mt-4 scroll-mt-[110px]">
          {showSkeleton ? (
            <div className={cn("grid gap-3", dense ? "grid-cols-3 sm:grid-cols-4 xl:grid-cols-6" : "grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5")}>
              {Array.from({ length: 12 }).map((_, i) => <NftCardSkeleton key={i} />)}
            </div>
          ) : results.length === 0 ? (
            <EmptyState
              icon={<Search className="size-5" />}
              title={effectiveStatus === "listed" && listings.length === 0 ? "Nothing listed yet" : "No items match"}
              body={
                effectiveStatus === "listed" && listings.length === 0
                  ? "Be the first: list one of your pieces, or make a collection offer holders can accept."
                  : "Try removing a filter or searching for another token ID."
              }
              action={
                effectiveStatus === "listed" ? (
                  <button type="button" onClick={() => { setStatus("all"); setStatusTouched(true); }} className="btn-soft h-10! px-4! text-[12px]!">
                    Show all items
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div ref={gridRef} className={cn("grid gap-3", dense ? "grid-cols-3 sm:grid-cols-4 xl:grid-cols-6" : "grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5")}>
                {pageItems.slice(0, visibleCount).map((id, index) => (
                  <NftCard
                    key={id.toString()}
                    collection={collection}
                    tokenId={id}
                    priority={index < (dense ? 12 : 10)}
                    meta={manifest ? manifestTokenMeta(collection, manifest, id) : undefined}
                    manifest={manifest}
                    manifestFailed={manifestFailed}
                    listing={byToken.get(id.toString())}
                    registry={registry}
                    viewer={viewer}
                    onBuy={onBuy}
                    compact={dense}
                    className="animate-step"
                  />
                ))}
              </div>
              <Pagination className="py-8" page={currentPage} pageCount={pageCount} onChange={goToPage} />
            </>
          )}
        </div>
      </div>

      <Modal open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filters" size="md" footer={<button type="button" onClick={() => setFiltersOpen(false)} className="btn-ink h-12! w-full">Show {formatCount(results.length)} items</button>}>
        {filters}
      </Modal>

      {buying && <CheckoutDialog open onClose={() => setBuying(null)} lines={[buying]} />}
    </div>
  );
}

function FilterPanel({
  status,
  onStatus,
  listedCount,
  total,
  totalPartial,
  currency,
  onCurrency,
  currencies,
  minInput,
  maxInput,
  onMin,
  onMax,
  unit,
  manifest,
  traits,
  onTraits,
}: {
  status: "all" | "listed";
  onStatus: (s: "all" | "listed") => void;
  listedCount: number;
  total?: number;
  totalPartial?: boolean;
  currency: "any" | Address;
  onCurrency: (c: "any" | Address) => void;
  currencies: ReturnType<typeof useCurrencies>["accepted"];
  minInput: string;
  maxInput: string;
  onMin: (v: string) => void;
  onMax: (v: string) => void;
  unit: string;
  manifest: ReturnType<typeof useCollectionManifest>["data"];
  traits: TraitSelection;
  onTraits: (t: TraitSelection) => void;
}) {
  const [openTrait, setOpenTrait] = useState<number | null>(null);
  const [traitSearch, setTraitSearch] = useState("");

  return (
    <div className="space-y-6">
      <section>
        <h3 className="mb-2.5 font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">Status</h3>
        <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-ink/[0.04] p-1">
          {([
            ["listed", "Buy now", listedCount],
            ["all", "All", total],
          ] as const).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              aria-pressed={status === id}
              onClick={() => onStatus(id)}
              className={cn(
                "flex h-10 items-center justify-center gap-1.5 rounded-xl text-[12px] font-semibold transition",
                status === id ? "bg-paper text-ink shadow-[0_6px_16px_-10px_rgba(39,33,50,0.6)]" : "text-ink-mute hover:text-ink",
              )}
            >
              {label}
              {count !== undefined && (
                <span className="font-mono text-[9px] text-ink-mute">
                  {formatCount(count)}
                  {id === "all" && totalPartial ? "+" : null}
                </span>
              )}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-2.5 font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">Currency</h3>
        <div className="flex flex-wrap gap-1.5">
          {[{ id: "any" as const, label: "Any" }, ...currencies.map((c) => ({ id: c.address, label: c.symbol }))].map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={currency === option.id}
              onClick={() => onCurrency(option.id)}
              className={cn(
                "rounded-full border px-3.5 py-1.5 text-[11px] font-semibold transition",
                currency === option.id ? "border-ink bg-ink text-cream" : "border-ink/10 bg-paper/60 text-ink-soft hover:border-ink/25",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-2.5 font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">
          Price {currency === "any" ? "(in ETH, ARIWA converted)" : `(${unit})`}
        </h3>
        <div className="grid grid-cols-2 gap-2">
          <input inputMode="decimal" placeholder="Min" value={minInput} onChange={(e) => onMin(e.target.value.replace(/[^0-9.]/g, ""))} className="field h-10 !min-h-10" aria-label="Minimum price" />
          <input inputMode="decimal" placeholder="Max" value={maxInput} onChange={(e) => onMax(e.target.value.replace(/[^0-9.]/g, ""))} className="field h-10 !min-h-10" aria-label="Maximum price" />
        </div>
        {status === "all" && (minInput || maxInput) && (
          <p className="mt-1.5 text-[10.5px] text-ink-mute">Price filters apply to listed items (Buy now).</p>
        )}
      </section>

      {manifest && manifest.traits.length > 0 && (
        <section>
          <h3 className="mb-2.5 font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">Traits</h3>
          <div className="space-y-1.5">
            {manifest.traits.map((trait, traitIndex) => {
              const selected = traits[traitIndex] ?? new Set<number>();
              const open = openTrait === traitIndex;
              const values = trait.values
                .map((value, valueIndex) => ({ value, valueIndex, count: manifest.valueCounts[traitIndex][valueIndex] }))
                .filter((v) => !traitSearch || v.value.toLowerCase().includes(traitSearch.toLowerCase()))
                .sort((a, b) => a.count - b.count);
              return (
                <div key={trait.type} className="overflow-hidden rounded-2xl border border-ink/[0.08] bg-paper/50">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => {
                      setOpenTrait(open ? null : traitIndex);
                      setTraitSearch("");
                    }}
                    className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left"
                  >
                    <span className="text-[12.5px] font-semibold text-ink">{trait.type}</span>
                    <span className="flex items-center gap-2">
                      {selected.size > 0 && <span className="rounded-full bg-iris px-1.5 font-mono text-[9px] text-white">{selected.size}</span>}
                      <span className="font-mono text-[10px] text-ink-mute">{trait.values.length}</span>
                      <ChevronDown className={cn("size-3.5 text-ink-mute transition", open && "rotate-180")} />
                    </span>
                  </button>
                  {open && (
                    <div className="border-t border-ink/[0.06] px-2 pb-2 pt-2">
                      {trait.values.length > 8 && (
                        <input value={traitSearch} onChange={(e) => setTraitSearch(e.target.value)} placeholder={`Search ${trait.type.toLowerCase()}`} className="field mb-1.5 h-9 !min-h-9 text-[12px]" />
                      )}
                      <div className="max-h-64 space-y-0.5 overflow-y-auto">
                        {values.map(({ value, valueIndex, count }) => {
                          const checked = selected.has(valueIndex);
                          return (
                            <label key={valueIndex} className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 text-[12px] hover:bg-ink/[0.04]">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const next = new Set(selected);
                                  if (checked) next.delete(valueIndex);
                                  else next.add(valueIndex);
                                  onTraits({ ...traits, [traitIndex]: next });
                                }}
                                className="size-4 accent-[var(--ariwa-iris)]"
                              />
                              <span className="min-w-0 flex-1 truncate text-ink">{value}</span>
                              <span className="font-mono text-[10px] text-ink-mute">
                                {count} · {((count / manifest.count) * 100).toFixed(count / manifest.count < 0.01 ? 1 : 0)}%
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Sweep                                                                      */
/* -------------------------------------------------------------------------- */

function SweepDialog({
  collection,
  listings,
  ethPerAriwa,
  manifest,
  onClose,
}: {
  collection: MarketCollection;
  listings: MarketListing[];
  ethPerAriwa: bigint | undefined;
  manifest: ReturnType<typeof useCollectionManifest>["data"];
  onClose: () => void;
}) {
  const { registry } = useCurrencies();
  const add = useCart((s) => s.add);
  const setOpen = useCart((s) => s.setOpen);
  const sorted = useMemo(
    () =>
      [...listings].sort((a, b) => {
        const va = toEthValue(a.price, a.currency, ethPerAriwa) ?? a.price;
        const vb = toEthValue(b.price, b.currency, ethPerAriwa) ?? b.price;
        return va < vb ? -1 : va > vb ? 1 : 0;
      }),
    [listings, ethPerAriwa],
  );
  const maxCount = Math.min(30, sorted.length);
  const [count, setCount] = useState(Math.min(3, maxCount));
  const [checkout, setCheckout] = useState(false);
  const picked = sorted.slice(0, count);
  const totals = new Map<string, bigint>();
  picked.forEach((l) => totals.set(l.currency.toLowerCase(), (totals.get(l.currency.toLowerCase()) ?? 0n) + l.price));
  const lines = picked.map((listing) => {
    const meta = manifestTokenMeta(collection, manifest, listing.tokenId);
    return {
      listing,
      item: toDialogItem(collection, listing.tokenId, meta),
    };
  });

  if (checkout) return <CheckoutDialog open onClose={onClose} lines={lines} />;

  return (
    <Modal
      open
      onClose={onClose}
      eyebrow="Sweep"
      title={`Sweep the ${collection.meta.name} floor`}
      footer={
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            className="btn-soft h-12!"
            disabled={count === 0}
            onClick={() => {
              lines.forEach(({ listing, item }) =>
                add({
                  listingId: listing.id.toString(),
                  collection: collection.address,
                  collectionName: collection.meta.name,
                  collectionSlug: collection.slug,
                  tokenId: listing.tokenId.toString(),
                  name: item.name,
                  image: item.image,
                  fullImage: item.fullImage,
                  currency: listing.currency,
                  price: listing.price.toString(),
                  seller: listing.seller,
                }),
              );
              onClose();
              setOpen(true);
            }}
          >
            Add to cart
          </button>
          <button type="button" className="btn-iris h-12!" disabled={count === 0} onClick={() => setCheckout(true)}>
            Buy {count}
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <div>
          <div className="flex items-end justify-between">
            <label htmlFor="sweep-count" className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">Items</label>
            <span className="font-header text-3xl font-extrabold tabular-nums text-ink">{count}</span>
          </div>
          <input
            id="sweep-count"
            type="range"
            min={1}
            max={Math.max(1, maxCount)}
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
            className="mt-3 w-full accent-[var(--ariwa-iris)]"
          />
          <p className="mt-1 text-[11px] text-ink-mute">Cheapest {count} of {sorted.length} listed items (up to 30 per checkout).</p>
        </div>
        <div className="flex -space-x-3 overflow-hidden py-1">
          {lines.slice(0, 12).map(({ listing, item }) => (
            <ItemImage key={listing.id.toString()} item={item} className="size-12 shrink-0 rounded-xl border-2 border-paper" />
          ))}
        </div>
        <PointsReward collection={collection} activity="sale" variant="block" />
        <dl className="space-y-2 rounded-2xl border border-ink/[0.07] bg-cream/50 px-4 py-3.5 text-[12px]">
          {[...totals.entries()].map(([currency, amount]) => (
            <div key={currency} className="flex justify-between">
              <dt className="text-ink-soft">Total in {currencyOf(registry, currency as Address).symbol}</dt>
              <dd className="font-header font-extrabold text-ink"><PriceTag amount={amount} currency={currencyOf(registry, currency as Address)} compact={false} /></dd>
            </div>
          ))}
        </dl>
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Offers tab                                                                 */
/* -------------------------------------------------------------------------- */

function CollectionOffersPanel({
  collection,
  offers,
  isLoading,
  viewer,
  manifest,
  onMakeOffer,
}: {
  collection: MarketCollection;
  offers: MarketOffer[];
  isLoading: boolean;
  viewer?: Address;
  manifest: ReturnType<typeof useCollectionManifest>["data"];
  onMakeOffer: () => void;
}) {
  const { registry } = useCurrencies();
  const owned = useOwnedTokens(viewer, [collection]);
  const flow = useTxFlow();
  const syncing = useMarketSyncing();
  const [accepting, setAccepting] = useState<MarketOffer | null>(null);
  const [picked, setPicked] = useState<{ offer: MarketOffer; item: DialogItem } | null>(null);

  if (isLoading) {
    return <div className="flex justify-center py-16"><Loader2 className="size-5 animate-spin text-ink-mute" /></div>;
  }
  if (offers.length === 0) {
    return (
      <EmptyState
        icon={<Layers className="size-5" />}
        title="No collection offers yet"
        body={`Offer on any ${collection.meta.name}. Holders can accept it instantly and your funds stay in escrow until then.`}
        action={
          <div className="flex flex-col items-center gap-2">
            <button type="button" onClick={onMakeOffer} className="btn-ink h-11! px-5! text-[12px]!">Make collection offer</button>
            <PointsReward collection={collection} activity="collection_offer" variant="line" />
          </div>
        }
      />
    );
  }

  const ownedItems = owned.data ?? [];

  return (
    <div className="ui-container overflow-hidden rounded-[22px]">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] text-left text-[12px]">
          <thead>
            <tr className="border-b border-ink/[0.07] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
              <th className="px-4 py-3 font-medium">Price per item</th>
              <th className="px-4 py-3 font-medium">Quantity</th>
              <th className="px-4 py-3 font-medium">Total</th>
              <th className="px-4 py-3 font-medium">Expires</th>
              <th className="px-4 py-3 font-medium">From</th>
              <th className="px-4 py-3 text-right font-medium" />
            </tr>
          </thead>
          <tbody>
            {offers.map((offer) => {
              const currency = currencyOf(registry, offer.currency);
              const mine = sameAddress(offer.bidder, viewer);
              return (
                <tr key={offer.id.toString()} className="border-b border-ink/[0.05] last:border-0">
                  <td className="px-4 py-3 font-semibold text-ink"><PriceTag amount={offer.price} currency={currency} /></td>
                  <td className="px-4 py-3 tabular-nums text-ink-soft">{offer.quantity}</td>
                  <td className="px-4 py-3 text-ink-soft">{formatAmount(offer.price * BigInt(offer.quantity), currency.decimals)} {currency.symbol}</td>
                  <td className="px-4 py-3 text-ink-soft">{timeLeft(offer.expiry)}</td>
                  <td className="px-4 py-3"><AddressLink address={offer.bidder} viewer={viewer} /></td>
                  <td className="px-4 py-3 text-right">
                    {mine ? (
                      <button
                        type="button"
                        disabled={(flow.running || flow.refreshing || syncing)}
                        onClick={() => flow.run([marketStep(`cancel-${offer.id}`, "Cancel offer", "cancelOffer", [offer.id])], { success: "Offer cancelled and refunded." })}
                        className="btn-ghost h-8! px-3! text-[11px]!"
                      >
                        {(flow.running || flow.refreshing || syncing) ? <Loader2 className="size-3.5 animate-spin" /> : "Cancel"}
                      </button>
                    ) : ownedItems.length > 0 ? (
                      <div className="flex flex-col items-end gap-1">
                        <PointsReward collection={collection} activity="sell" variant="line" />
                        <button type="button" disabled={syncing} onClick={() => setAccepting(offer)} className="btn-ink h-8! px-3! text-[11px]!">
                          {syncing ? <Loader2 className="size-3.5 animate-spin" /> : "Accept"}
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {accepting && !picked && (
        <Modal open onClose={() => setAccepting(null)} title="Choose an item to sell" eyebrow="Accept collection offer">
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {ownedItems.map(({ tokenId }) => (
              <PickTile
                key={tokenId.toString()}
                item={toDialogItem(collection, tokenId, manifestTokenMeta(collection, manifest, tokenId))}
                onPick={(item) => setPicked({ offer: accepting, item })}
              />
            ))}
          </div>
        </Modal>
      )}
      {picked && (
        <AcceptOfferDialog
          open
          offer={picked.offer}
          item={picked.item}
          onClose={() => {
            setPicked(null);
            setAccepting(null);
          }}
        />
      )}
    </div>
  );
}

function CollectionActivity({
  collection,
  collections,
  viewer,
}: {
  collection: MarketCollection;
  collections: MarketCollection[];
  viewer?: Address;
}) {
  const activity = useMarketActivity({ collection: collection.address });
  return (
    <ActivityTable
      items={activity.data}
      isLoading={activity.isLoading}
      isError={activity.isError}
      collections={collections}
      viewer={viewer}
    />
  );
}
