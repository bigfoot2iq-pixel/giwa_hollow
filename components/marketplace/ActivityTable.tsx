"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import {
  ArrowRight,
  ArrowRightLeft,
  ArrowUpRight,
  Ban,
  HandCoins,
  Layers,
  Loader2,
  ShoppingCart,
  Sparkles,
  Tag,
} from "lucide-react";
import type { Address } from "viem";
import { cn } from "@/lib/utils/cn";
import { foldCancelledOffers, GROUP_KINDS, type ActivityGroup } from "@/lib/marketplace/activity-groups";
import { useActivityTable } from "@/lib/marketplace/hooks/activity";
import { currencyOf, useCurrencies, useNow } from "@/lib/marketplace/hooks/collections";
import { txUrl } from "@/lib/marketplace/hooks/flow";
import { formatTokenId, timeAgo } from "@/lib/marketplace/format";
import { fillTemplate, resolveMediaUrl } from "@/lib/marketplace/metadata";
import type { ActivityItem, ActivityKind, CurrencyInfo, MarketCollection } from "@/lib/marketplace/types";
import { useCollectionManifest, useTokenMeta } from "@/lib/marketplace/hooks/tokens";
import { AddressLink, EmptyState, NftImage, PriceTag } from "./ui";

const KIND: Record<ActivityKind, { label: string; icon: typeof Tag; tone: string }> = {
  sale: { label: "Sale", icon: ShoppingCart, tone: "bg-mint text-mint-ink" },
  listing: { label: "Listing", icon: Tag, tone: "bg-sky text-sky-ink" },
  listing_cancelled: { label: "Delisted", icon: Ban, tone: "bg-ink/[0.06] text-ink-mute" },
  offer: { label: "Offer", icon: HandCoins, tone: "bg-lilac text-lilac-ink" },
  collection_offer: { label: "Collection offer", icon: Layers, tone: "bg-lilac text-lilac-ink" },
  offer_cancelled: { label: "Offer cancelled", icon: Ban, tone: "bg-ink/[0.06] text-ink-mute" },
  transfer: { label: "Transfer", icon: ArrowRightLeft, tone: "bg-peach text-peach-ink" },
  mint: { label: "Mint", icon: Sparkles, tone: "bg-butter text-butter-ink" },
};

const FILTERS = [
  { id: "sale", label: "Sales", kinds: GROUP_KINDS.sale },
  { id: "listing", label: "Listings", kinds: GROUP_KINDS.listing },
  { id: "offer", label: "Offers", kinds: GROUP_KINDS.offer },
  { id: "transfer", label: "Transfers", kinds: ["transfer", "mint"] },
] as const;

type FilterId = (typeof FILTERS)[number]["id"];

function ItemCell({ item, collections }: { item: ActivityItem; collections: Map<string, MarketCollection> }) {
  const collection = collections.get(item.collection.toLowerCase());
  const manifest = useCollectionManifest(collection);
  const { meta } = useTokenMeta(collection, item.tokenId ?? undefined, manifest.data, manifest.isError);
  if (!collection) return <span className="font-mono text-[11px] text-ink-mute">{item.collection.slice(0, 8)}…</span>;
  if (item.tokenId === null) {
    return (
      <Link href={`/marketplace/${collection.slug}`} className="flex items-center gap-2.5 hover:text-iris-deep">
        <span className="flex size-9 items-center justify-center rounded-lg bg-lilac text-lilac-ink">
          <Layers className="size-4" />
        </span>
        <span className="truncate text-[12px] font-semibold">Any {collection.meta.name}</span>
      </Link>
    );
  }
  const thumb =
    meta?.thumbnail ??
    (collection.meta.thumbnail ? resolveMediaUrl(fillTemplate(collection.meta.thumbnail, item.tokenId)) : undefined);
  return (
    <Link prefetch={false} href={`/marketplace/${collection.slug}/${item.tokenId}`} className="flex min-w-0 items-center gap-2.5 hover:text-iris-deep">
      <NftImage sources={[thumb, meta?.image]} alt="" className="size-9 shrink-0 rounded-lg" />
      <span className="min-w-0">
        <span className="block truncate text-[12px] font-semibold">{meta?.name ?? `#${formatTokenId(item.tokenId)}`}</span>
        <span className="block truncate font-mono text-[9px] uppercase tracking-[0.1em] text-ink-mute">{collection.meta.name}</span>
      </span>
    </Link>
  );
}

function TxTime({ item }: { item: ActivityItem }) {
  // A poll that finds nothing new does not re-render the row, so the label needs its own clock.
  const now = useNow();
  return (
    <a
      href={txUrl(item.txHash)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 whitespace-nowrap text-ink-mute transition hover:text-iris-deep"
      title={item.timestamp ? new Date(item.timestamp * 1000).toLocaleString() : undefined}
    >
      {item.timestamp ? timeAgo(item.timestamp, now) : "—"}
      <ArrowUpRight className="size-3" />
    </a>
  );
}

function kindLabel(item: ActivityItem) {
  return `${KIND[item.kind].label}${item.quantity && item.quantity > 1 ? ` ×${item.quantity}` : ""}`;
}

/**
 * One event as a two-line row: event and parties on the left, price and time
 * on the right. Fits narrow panels (the item page) without a scrollbar.
 */
function ActivityListRow({
  item,
  registry,
  collections,
  showItem,
  viewer,
}: {
  item: ActivityItem;
  registry: Map<string, CurrencyInfo>;
  collections: Map<string, MarketCollection>;
  showItem: boolean;
  viewer?: Address;
}) {
  const kind = KIND[item.kind];
  const Icon = kind.icon;
  // A mint's "from" is the zero address; listings and offers have no "to".
  const from = item.kind === "mint" ? null : item.from;
  const to = item.to;
  return (
    <li className="flex items-center gap-3 px-4 py-3 transition hover:bg-ink/[0.02]">
      <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", kind.tone)} aria-hidden>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-semibold text-ink">{kindLabel(item)}</p>
        {showItem && (
          <div className="mt-1.5">
            <ItemCell item={item} collections={collections} />
          </div>
        )}
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1 text-[11px] text-ink-mute">
          {from && to ? (
            <>
              <span className="sr-only">From</span>
              <AddressLink address={from} viewer={viewer} />
              <ArrowRight className="size-3 shrink-0" aria-label="to" />
              <AddressLink address={to} viewer={viewer} />
            </>
          ) : from ? (
            <>
              by <AddressLink address={from} viewer={viewer} />
            </>
          ) : to ? (
            <>
              to <AddressLink address={to} viewer={viewer} />
            </>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
        {item.price !== undefined && item.currency ? (
          <PriceTag amount={item.price} currency={currencyOf(registry, item.currency)} className="text-[12.5px] font-semibold text-ink" />
        ) : null}
        <span className="text-[11px]">
          <TxTime item={item} />
        </span>
      </div>
    </li>
  );
}

export function ActivityTable({
  items,
  isLoading,
  isError,
  collections,
  showItem = true,
  viewer,
  allowTransfers = false,
  layout = "table",
  maxHeightClassName,
  onFilterChange,
  isLoadingMore = false,
  foldCancelled = false,
  onRetry,
}: {
  items: ActivityItem[] | undefined;
  isLoading: boolean;
  isError?: boolean;
  collections: MarketCollection[];
  showItem?: boolean;
  viewer?: Address;
  allowTransfers?: boolean;
  /** "list" stacks each event on two lines, for narrow panels. */
  layout?: "table" | "list";
  /** Tailwind max-height (e.g. "max-h-96") that caps the card and adds a scrollbar. */
  maxHeightClassName?: string;
  /** Called with the selected filters, for callers that load each group on demand. */
  onFilterChange?: (groups: ActivityGroup[]) => void;
  /** More rows for the selected filters are on their way. */
  isLoadingMore?: boolean;
  /** Leave cancelled offers out of the unfiltered view, with a control to show them. */
  foldCancelled?: boolean;
  onRetry?: () => void;
}) {
  const { registry } = useCurrencies();
  const [active, setActive] = useState<Set<FilterId>>(new Set());
  // Paint the latest 10 rows first; "Show more" adds another 10 on demand.
  const [limit, setLimit] = useState(10);
  const [showCancelled, setShowCancelled] = useState(false);
  const byAddress = useMemo(
    () => new Map(collections.map((c) => [c.address.toLowerCase(), c])),
    [collections],
  );

  const { items: filtered, hidden } = useMemo(() => {
    // Always show the latest activity first, regardless of source ordering.
    const list = [...(items ?? [])].sort(
      (a, b) =>
        b.timestamp - a.timestamp ||
        (a.blockNumber === b.blockNumber
          ? b.logIndex - a.logIndex
          : a.blockNumber > b.blockNumber
            ? -1
            : 1),
    );
    if (active.size === 0) return foldCancelled && !showCancelled ? foldCancelledOffers(list) : { items: list, hidden: 0 };
    const kinds = new Set<string>(FILTERS.filter((f) => active.has(f.id)).flatMap((f) => [...f.kinds]));
    return { items: list.filter((item) => kinds.has(item.kind)), hidden: 0 };
  }, [items, active, foldCancelled, showCancelled]);

  const select = (next: Set<FilterId>) => {
    setActive(next);
    setLimit(10);
    onFilterChange?.([...next].filter((id): id is ActivityGroup => id !== "transfer"));
  };
  const toggle = (id: FilterId) => {
    const next = new Set(active);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    select(next);
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        {FILTERS.filter((f) => allowTransfers || f.id !== "transfer").map((filter) => (
          <button
            key={filter.id}
            type="button"
            aria-pressed={active.has(filter.id)}
            onClick={() => toggle(filter.id)}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-[11px] font-semibold transition",
              active.has(filter.id)
                ? "border-ink bg-ink text-cream"
                : "border-ink/10 bg-paper/60 text-ink-soft hover:border-ink/25 hover:text-ink",
            )}
          >
            {filter.label}
          </button>
        ))}
        {active.size > 0 && (
          <button type="button" onClick={() => select(new Set())} className="px-2 text-[11px] font-medium text-iris-deep hover:underline">
            Clear
          </button>
        )}
        {foldCancelled && active.size === 0 && (hidden > 0 || showCancelled) && (
          <button
            type="button"
            aria-pressed={showCancelled}
            onClick={() => setShowCancelled((v) => !v)}
            className="ml-auto px-2 text-[11px] font-medium text-ink-mute transition hover:text-ink"
          >
            {showCancelled ? "Hide cancelled offers" : "Show cancelled offers"}
          </button>
        )}
      </div>

      {isLoading || (isLoadingMore && filtered.length === 0) ? (
        <div className="flex items-center justify-center gap-2 py-16 text-[12px] text-ink-mute">
          <Loader2 className="size-4 animate-spin" /> Reading activity from GIWA…
        </div>
      ) : isError && filtered.length === 0 ? (
        <EmptyState
          title="Activity is unavailable"
          body="The GIWA explorer did not answer. Try again in a moment."
          action={
            onRetry && (
              <button type="button" onClick={onRetry} className="btn-soft h-10! px-4! text-[12px]!">
                Try again
              </button>
            )
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title={active.size > 0 ? "Nothing here yet" : "No activity yet"}
          body={active.size > 0 ? "No events match these filters." : "Sales, listings and offers will show up here as they happen."}
        />
      ) : (
        <div
          className={cn(
            "ui-container rounded-[22px]",
            maxHeightClassName
              ? cn("overflow-y-auto overflow-x-hidden overscroll-contain", maxHeightClassName)
              : "overflow-hidden",
          )}
        >
          {layout === "list" ? (
            <ul className="divide-y divide-ink/[0.05]">
              {filtered.slice(0, limit).map((item) => (
                <ActivityListRow
                  key={item.key}
                  item={item}
                  registry={registry}
                  collections={byAddress}
                  showItem={showItem}
                  viewer={viewer}
                />
              ))}
            </ul>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[12px]">
                <thead>
                  <tr className="border-b border-ink/[0.07] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                    <th className="px-4 py-3 font-medium">Event</th>
                    {showItem && <th className="px-4 py-3 font-medium">Item</th>}
                    <th className="px-4 py-3 font-medium">Price</th>
                    <th className="px-4 py-3 font-medium">From</th>
                    <th className="px-4 py-3 font-medium">To</th>
                    <th className="px-4 py-3 text-right font-medium">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, limit).map((item) => {
                    const kind = KIND[item.kind];
                    const Icon = kind.icon;
                    return (
                      <tr key={item.key} className="border-b border-ink/[0.05] last:border-0 hover:bg-ink/[0.02]">
                        <td className="px-4 py-3">
                          <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-semibold", kind.tone)}>
                            <Icon className="size-3" />
                            {kindLabel(item)}
                          </span>
                        </td>
                        {showItem && (
                          <td className="max-w-[220px] px-4 py-2.5">
                            <ItemCell item={item} collections={byAddress} />
                          </td>
                        )}
                        <td className="px-4 py-3 font-semibold text-ink">
                          {item.price !== undefined && item.currency ? (
                            <PriceTag amount={item.price} currency={currencyOf(registry, item.currency)} />
                          ) : (
                            <span className="text-ink-faint">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {item.kind === "mint" ? <span className="text-ink-faint">—</span> : <AddressLink address={item.from} viewer={viewer} />}
                        </td>
                        <td className="px-4 py-3">
                          <AddressLink address={item.to} viewer={viewer} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <TxTime item={item} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {filtered.length > limit && (
            <div className="border-t border-ink/[0.06] p-3 text-center">
              <button type="button" onClick={() => setLimit((l) => l + 10)} className="btn-ghost h-9! px-4! text-[11px]!">
                Show more
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The live activity of one collection, or of the whole marketplace. */
export function MarketActivity({
  collection,
  collections,
  viewer,
}: {
  collection?: MarketCollection;
  collections: MarketCollection[];
  viewer?: Address;
}) {
  const [groups, setGroups] = useState<ActivityGroup[]>([]);
  const activity = useActivityTable(collection?.address, groups);
  return (
    <ActivityTable
      items={activity.items}
      isLoading={activity.isLoading}
      isLoadingMore={activity.isLoadingMore}
      isError={activity.isError}
      onRetry={activity.refetch}
      collections={collections}
      viewer={viewer}
      onFilterChange={setGroups}
      foldCancelled
    />
  );
}
