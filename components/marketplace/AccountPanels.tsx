"use client";

/**
 * Wallet panels shared by the profile page (all collections) and the
 * collection page's "Your items" tab (one collection): collected items,
 * listings, offers made and offers received.
 */

import { useMemo, useState, type ReactNode } from "react";
import Link from "@/components/ui/link";
import type { Address } from "viem";
import { HandCoins, Layers, Loader2, Tag, X } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { formatAmount, sameAddress, timeLeft } from "@/lib/marketplace/format";
import { currencyOf, toEthValue, useAriwaEthRate, useCurrencies, useNow } from "@/lib/marketplace/hooks/collections";
import { useCollectionListings, useCollectionOrderSummary, type ReceivedOffer } from "@/lib/marketplace/hooks/orders";
import { manifestTokenMeta, useCollectionManifest, useTokenMeta } from "@/lib/marketplace/hooks/tokens";
import { marketStep, useMarketSyncing, useTxFlow } from "@/lib/marketplace/hooks/flow";
import type { MarketCollection, MarketListing, MarketOffer } from "@/lib/marketplace/types";
import { PickTile, toDialogItem, type DialogItem } from "./dialog-item";
import { AcceptOfferDialog, ListDialog } from "./lazy";
import { NftCard, NftCardSkeleton, itemHref } from "./NftCard";
import { PointsReward, PointsRewardForItems } from "./PointsReward";
import { AddressLink, EmptyState, Modal, NftImage, PriceTag } from "./ui";

export type Holding = { collection: MarketCollection; tokenId: bigint };
type Floor = { price: bigint; currency: Address };

function PanelSpinner() {
  return (
    <div className="flex justify-center py-16">
      <Loader2 className="size-5 animate-spin text-ink-mute" />
    </div>
  );
}

const holdingKey = (collection: Address, tokenId: bigint) => `${collection.toLowerCase()}:${tokenId}`;

/* -------------------------------------------------------------------------- */
/* Collected                                                                  */
/* -------------------------------------------------------------------------- */

type ListedFilter = "all" | "listed" | "unlisted";

export function CollectedPanel({
  owned,
  isLoading,
  isError,
  collections,
  listings,
  isSelf,
  viewer,
  flat = false,
  empty,
}: {
  owned?: Holding[];
  isLoading: boolean;
  isError: boolean;
  collections: MarketCollection[];
  /** The wallet's active listings. */
  listings: MarketListing[];
  isSelf: boolean;
  viewer?: Address;
  /** One collection: no per-collection headings. */
  flat?: boolean;
  /** Replaces the default empty state. */
  empty?: ReactNode;
}) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Map<string, DialogItem>>(new Map());
  const [filter, setFilter] = useState<ListedFilter>("all");
  const [listing, setListing] = useState<{ items: DialogItem[]; existing?: MarketListing | null; floor?: Floor | null } | null>(null);
  const listingByToken = useMemo(() => {
    const map = new Map<string, MarketListing>();
    listings.forEach((l) => map.set(holdingKey(l.collection, l.tokenId), l));
    return map;
  }, [listings]);

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => <NftCardSkeleton key={i} />)}
      </div>
    );
  }
  if (isError) return <EmptyState title="Could not read the wallet" body="The GIWA explorer did not answer. Try again in a moment." />;
  if (!owned || owned.length === 0) {
    return (
      empty ?? (
        <EmptyState
          icon={<Layers className="size-5" />}
          title={isSelf ? "No items yet" : "Nothing collected yet"}
          body={isSelf ? "NFTs you hold from marketplace collections show up here, ready to list." : "This wallet holds no NFTs from marketplace collections."}
          action={<Link href="/marketplace" className="btn-ink h-11! px-5! text-[12px]!">Explore collections</Link>}
        />
      )
    );
  }

  const isListed = (h: Holding) => listingByToken.has(holdingKey(h.collection.address, h.tokenId));
  const listedCount = owned.filter(isListed).length;
  const shown = filter === "all" ? owned : owned.filter((h) => (filter === "listed") === isListed(h));
  const groups = collections
    .map((collection) => ({
      collection,
      tokenIds: shown.filter((o) => sameAddress(o.collection.address, collection.address)).map((o) => o.tokenId),
    }))
    .filter((group) => group.tokenIds.length > 0);

  const toggle = (item: DialogItem) =>
    setSelected((prev) => {
      const next = new Map(prev);
      const key = holdingKey(item.collection.address, item.tokenId);
      if (next.has(key)) next.delete(key);
      else next.set(key, item);
      return next;
    });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Listing status" className="flex flex-wrap gap-1.5">
          {([
            ["all", "All", owned.length],
            ["listed", "Listed", listedCount],
            ["unlisted", "Not listed", owned.length - listedCount],
          ] as const).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[11.5px] font-semibold transition",
                filter === id ? "border-iris/40 bg-iris/[0.08] text-iris-deep" : "border-ink/10 bg-paper/60 text-ink-soft hover:border-ink/25",
              )}
            >
              {label}
              <span className="font-mono text-[9.5px] text-ink-mute">{count}</span>
            </button>
          ))}
        </div>
        {isSelf && (
          <button
            type="button"
            onClick={() => {
              setSelecting((v) => !v);
              setSelected(new Map());
            }}
            className={cn("h-10! px-4! text-[12px]!", selecting ? "btn-ink" : "btn-soft")}
          >
            {selecting ? <X className="size-3.5" /> : <Tag className="size-3.5" />}
            {selecting ? "Cancel selection" : "Select to list"}
          </button>
        )}
      </div>
      {selecting && (
        <div className="-mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12px] text-ink-mute">Pick items, then list them together in one transaction.</p>
          <PointsRewardForItems items={owned} activity="listing" variant="pill" />
        </div>
      )}

      {groups.length === 0 ? (
        <EmptyState
          icon={<Tag className="size-5" />}
          title={filter === "listed" ? "Nothing listed" : "Everything is listed"}
          body={filter === "listed" ? "None of these items is for sale right now." : "Every item here already has an active listing."}
          action={<button type="button" onClick={() => setFilter("all")} className="btn-soft h-10! px-4! text-[12px]!">Show all items</button>}
        />
      ) : (
        <div className="space-y-10">
          {groups.map(({ collection, tokenIds }) => (
            <CollectedGroup
              key={collection.address}
              collection={collection}
              tokenIds={tokenIds}
              listingByToken={listingByToken}
              isSelf={isSelf}
              viewer={viewer}
              heading={!flat}
              selecting={selecting}
              selected={selected}
              onToggle={toggle}
              onList={(item, existing, floor) => setListing({ items: [item], existing, floor })}
            />
          ))}
        </div>
      )}

      {selecting && selected.size > 0 && (
        <div className="fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
          <div className="flex items-center gap-3 rounded-full border border-ink/10 bg-paper/95 py-2 pl-5 pr-2 shadow-[0_24px_60px_-24px_rgba(39,33,50,0.7)] backdrop-blur-xl">
            <span className="text-[12.5px] font-semibold text-ink">{selected.size} selected</span>
            <button type="button" onClick={() => setSelected(new Map())} className="text-[12px] text-ink-mute hover:text-ink">Clear</button>
            <button type="button" onClick={() => setListing({ items: [...selected.values()] })} className="btn-iris h-10! px-5! text-[12px]!">
              List {selected.size} {selected.size === 1 ? "item" : "items"}
            </button>
          </div>
        </div>
      )}

      {listing && (
        <ListDialog
          open
          onClose={() => {
            setListing(null);
            setSelected(new Map());
            setSelecting(false);
          }}
          items={listing.items}
          existing={listing.existing}
          floor={listing.floor}
        />
      )}
    </div>
  );
}

function CollectedGroup({
  collection,
  tokenIds,
  listingByToken,
  isSelf,
  viewer,
  heading,
  selecting,
  selected,
  onToggle,
  onList,
}: {
  collection: MarketCollection;
  tokenIds: bigint[];
  listingByToken: Map<string, MarketListing>;
  isSelf: boolean;
  viewer?: Address;
  heading: boolean;
  selecting: boolean;
  selected: Map<string, DialogItem>;
  onToggle: (item: DialogItem) => void;
  onList: (item: DialogItem, existing: MarketListing | null, floor: Floor | null) => void;
}) {
  const { registry } = useCurrencies();
  const manifest = useCollectionManifest(collection);
  const collectionListings = useCollectionListings(collection.address);
  const floor = collectionListings.floor
    ? { price: collectionListings.floor.listing.price, currency: collectionListings.floor.listing.currency }
    : null;

  return (
    <section>
      {heading && (
        <Link href={`/marketplace/${collection.slug}`} className="mb-3 inline-flex items-center gap-2 font-header text-lg font-extrabold tracking-[-0.03em] text-ink hover:text-iris-deep">
          {collection.meta.name}
          <span className="font-mono text-[11px] font-normal text-ink-mute">{tokenIds.length}</span>
        </Link>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
        {tokenIds.map((tokenId) => {
          const key = holdingKey(collection.address, tokenId);
          const meta = manifest.data ? manifestTokenMeta(collection, manifest.data, tokenId) : undefined;
          const listing = listingByToken.get(key) ?? collectionListings.byToken.get(tokenId.toString());
          const ownListing = listing && sameAddress(listing.seller, viewer) ? listing : listingByToken.get(key);
          const item: DialogItem = toDialogItem(collection, tokenId, meta);
          return (
            <NftCard
              key={key}
              collection={collection}
              tokenId={tokenId}
              meta={meta}
              manifest={manifest.data}
              manifestFailed={manifest.isError}
              listing={ownListing ?? undefined}
              registry={registry}
              viewer={viewer}
              owned={isSelf && !selecting}
              selectable={selecting}
              selected={selected.has(key)}
              onSelect={(m) => onToggle(m ? toDialogItem(collection, tokenId, m) : item)}
              onList={(m) => onList(m ? toDialogItem(collection, tokenId, m) : item, ownListing ?? null, floor)}
            />
          );
        })}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Listings                                                                   */
/* -------------------------------------------------------------------------- */

function ItemThumb({ collection, tokenId }: { collection?: MarketCollection; tokenId: bigint }) {
  const manifest = useCollectionManifest(collection);
  const { meta } = useTokenMeta(collection, tokenId, manifest.data, manifest.isError);
  if (!collection) return <span className="font-mono text-[11px] text-ink-mute">#{tokenId.toString()}</span>;
  const name = meta?.name ?? `${collection.meta.name} #${tokenId}`;
  return (
    <Link prefetch={false} href={itemHref(collection, tokenId)} className="flex min-w-0 items-center gap-2.5 hover:text-iris-deep">
      <NftImage sources={[meta?.thumbnail, meta?.image]} alt="" className="size-10 shrink-0 rounded-lg" />
      <span className="min-w-0">
        <span className="block truncate text-[12.5px] font-semibold">{name}</span>
        <span className="block truncate font-mono text-[9px] uppercase tracking-[0.1em] text-ink-mute">{collection.meta.name}</span>
      </span>
    </Link>
  );
}

function CollectionThumb({ collection, note }: { collection?: MarketCollection; note?: string }) {
  return (
    <Link href={collection ? `/marketplace/${collection.slug}` : "#"} className="flex items-center gap-2.5 hover:text-iris-deep">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-lilac text-lilac-ink"><Layers className="size-4" /></span>
      <span className="min-w-0">
        <span className="block truncate text-[12.5px] font-semibold">Any {collection?.meta.name ?? "item"}</span>
        {note && <span className="block truncate text-[10px] text-ink-mute">{note}</span>}
      </span>
    </Link>
  );
}

function listingStatus(listing: MarketListing, now: number) {
  if (listing.valid) return { label: "Active", tone: "bg-success/12 text-success-ink" };
  if (listing.expiry <= now) return { label: "Expired", tone: "bg-ink/[0.06] text-ink-mute" };
  return { label: "Inactive", tone: "bg-warning/12 text-warning-ink" };
}

export function ListingsPanel({
  listings,
  isLoading,
  collections,
  isSelf,
  emptyAction,
}: {
  listings?: MarketListing[];
  isLoading: boolean;
  collections: MarketCollection[];
  isSelf: boolean;
  emptyAction?: ReactNode;
}) {
  const { registry } = useCurrencies();
  const flow = useTxFlow();
  const now = useNow();
  const [editing, setEditing] = useState<{ listing: MarketListing; collection: MarketCollection } | null>(null);
  const syncing = useMarketSyncing();
  const busy = flow.running || flow.refreshing || syncing;
  const byAddress = useMemo(() => new Map(collections.map((c) => [c.address.toLowerCase(), c])), [collections]);

  if (isLoading) return <PanelSpinner />;
  if (!listings || listings.length === 0) {
    return (
      <EmptyState
        icon={<Tag className="size-5" />}
        title="No listings"
        body={isSelf ? "Items you list for sale appear here." : "This wallet has nothing listed."}
        action={isSelf ? emptyAction : undefined}
      />
    );
  }
  const inactive = listings.filter((l) => !l.valid);

  return (
    <div className="space-y-3">
      {isSelf && inactive.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-warning/25 bg-warning/[0.06] px-4 py-3">
          <p className="text-[12px] text-warning-ink">{inactive.length} inactive {inactive.length === 1 ? "listing" : "listings"} can be cleared.</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => flow.run([marketStep("clear", `Cancel ${inactive.length} listings`, "cancelListings", [inactive.map((l) => l.id)])], { success: "Inactive listings cleared." })}
            className="btn-ghost h-9! px-3! text-[11px]!"
          >
            {busy && <Loader2 className="mr-1.5 inline size-3 animate-spin" />}
            Clear inactive
          </button>
        </div>
      )}
      <div className="ui-container overflow-hidden rounded-[22px]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[12px]">
            <thead>
              <tr className="border-b border-ink/[0.07] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                <th className="px-4 py-3 font-medium">Item</th>
                <th className="px-4 py-3 font-medium">Price</th>
                <th className="px-4 py-3 font-medium">Expires</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {listings.map((listing) => {
                const collection = byAddress.get(listing.collection.toLowerCase());
                const status = listingStatus(listing, now);
                return (
                  <tr key={listing.id.toString()} className="border-b border-ink/[0.05] last:border-0">
                    <td className="max-w-[260px] px-4 py-2.5"><ItemThumb collection={collection} tokenId={listing.tokenId} /></td>
                    <td className="px-4 py-3 font-semibold text-ink"><PriceTag amount={listing.price} currency={currencyOf(registry, listing.currency)} /></td>
                    <td className="px-4 py-3 text-ink-soft">{timeLeft(listing.expiry, now)}</td>
                    <td className="px-4 py-3"><span className={cn("rounded-full px-2.5 py-1 text-[10.5px] font-semibold", status.tone)}>{status.label}</span></td>
                    <td className="px-4 py-3 text-right">
                      {isSelf && (
                        <div className="flex justify-end gap-1.5">
                          {collection && listing.valid && (
                            <button type="button" disabled={busy} onClick={() => setEditing({ listing, collection })} className="btn-ghost h-8! px-3! text-[11px]!">Edit</button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => flow.run([marketStep(`cancel-${listing.id}`, "Cancel listing", "cancelListing", [listing.id])], { success: "Listing cancelled." })}
                            className="btn-ghost h-8! px-3! text-[11px]!"
                          >
                            {busy && <Loader2 className="mr-1.5 inline size-3 animate-spin" />}
                            Cancel
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {editing && (
        <EditListing listing={editing.listing} collection={editing.collection} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function EditListing({ listing, collection, onClose }: { listing: MarketListing; collection: MarketCollection; onClose: () => void }) {
  const manifest = useCollectionManifest(collection);
  const { meta } = useTokenMeta(collection, listing.tokenId, manifest.data, manifest.isError);
  return (
    <ListDialog
      open
      onClose={onClose}
      existing={listing}
      items={[toDialogItem(collection, listing.tokenId, meta)]}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Offers made                                                                */
/* -------------------------------------------------------------------------- */

export function OffersMadePanel({
  offers,
  isLoading,
  collections,
  isSelf,
  emptyAction,
}: {
  offers?: MarketOffer[];
  isLoading: boolean;
  collections: MarketCollection[];
  isSelf: boolean;
  emptyAction?: ReactNode;
}) {
  const { registry } = useCurrencies();
  const flow = useTxFlow();
  const syncing = useMarketSyncing();
  const busy = flow.running || flow.refreshing || syncing;
  const now = useNow();
  const byAddress = useMemo(() => new Map(collections.map((c) => [c.address.toLowerCase(), c])), [collections]);

  if (isLoading) return <PanelSpinner />;
  if (!offers || offers.length === 0) {
    return (
      <EmptyState
        icon={<HandCoins className="size-5" />}
        title="No open offers"
        body={isSelf ? "Offers you make are held in escrow and listed here until accepted, cancelled or refunded." : "This wallet has no open offers."}
        action={isSelf ? emptyAction : undefined}
      />
    );
  }

  return (
    <div className="ui-container overflow-hidden rounded-[22px]">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] text-left text-[12px]">
          <thead>
            <tr className="border-b border-ink/[0.07] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
              <th className="px-4 py-3 font-medium">Item</th>
              <th className="px-4 py-3 font-medium">Price</th>
              <th className="px-4 py-3 font-medium">Qty</th>
              <th className="px-4 py-3 font-medium">In escrow</th>
              <th className="px-4 py-3 font-medium">Expires</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {offers.map((offer) => {
              const collection = byAddress.get(offer.collection.toLowerCase());
              const currency = currencyOf(registry, offer.currency);
              const expired = offer.expiry <= now;
              return (
                <tr key={offer.id.toString()} className="border-b border-ink/[0.05] last:border-0">
                  <td className="max-w-[260px] px-4 py-2.5">
                    {offer.isCollectionOffer ? <CollectionThumb collection={collection} /> : <ItemThumb collection={collection} tokenId={offer.tokenId} />}
                  </td>
                  <td className="px-4 py-3 font-semibold text-ink"><PriceTag amount={offer.price} currency={currency} /></td>
                  <td className="px-4 py-3 tabular-nums text-ink-soft">{offer.quantity}</td>
                  <td className="px-4 py-3 text-ink-soft">{formatAmount(offer.price * BigInt(offer.quantity), currency.decimals)} {currency.symbol}</td>
                  <td className={cn("px-4 py-3", expired ? "text-warning-ink" : "text-ink-soft")}>{timeLeft(offer.expiry, now)}</td>
                  <td className="px-4 py-3 text-right">
                    {isSelf && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => flow.run([marketStep(`cancel-${offer.id}`, expired ? "Refund offer" : "Cancel offer", "cancelOffer", [offer.id])], { success: "Offer cancelled and refunded." })}
                        className={cn("h-8! px-3! text-[11px]!", expired ? "btn-ink" : "btn-ghost")}
                      >
                        {busy && <Loader2 className="mr-1.5 inline size-3 animate-spin" />}
                        {expired ? "Refund" : "Cancel"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Offers received                                                            */
/* -------------------------------------------------------------------------- */

export function OffersReceivedPanel({
  rows,
  isLoading,
  isError,
  owned,
  isSelf,
  viewer,
}: {
  /** From useOffersReceived. */
  rows: ReceivedOffer[];
  isLoading: boolean;
  isError?: boolean;
  owned?: Holding[];
  isSelf: boolean;
  viewer?: Address;
}) {
  const now = useNow();
  const [accepting, setAccepting] = useState<{ offer: MarketOffer; item: DialogItem } | null>(null);
  const [picking, setPicking] = useState<{ offer: MarketOffer; collection: MarketCollection } | null>(null);

  if (isLoading) return <PanelSpinner />;
  if (rows.length === 0) {
    if (isError) return <EmptyState title="Could not load offers" body="GIWA did not answer. Try again in a moment." />;
    return (
      <EmptyState
        icon={<HandCoins className="size-5" />}
        title="No offers received"
        body={
          owned?.length
            ? "No open offers on these items yet. Item offers and collection offers that can be accepted show up here."
            : "Offers on items held here, and collection offers they can fill, show up here."
        }
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="ui-container overflow-hidden rounded-[22px]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-[12px]">
            <thead>
              <tr className="border-b border-ink/[0.07] font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                <th className="px-4 py-3 font-medium">Item</th>
                <th className="px-4 py-3 font-medium">Offer</th>
                <th className="px-4 py-3 font-medium">Floor difference</th>
                <th className="px-4 py-3 font-medium">Expires</th>
                <th className="px-4 py-3 font-medium">From</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <ReceivedOfferRow
                  key={`${row.tokenId === undefined ? "c" : "t"}-${row.offer.id}`}
                  row={row}
                  now={now}
                  isSelf={isSelf}
                  viewer={viewer}
                  onAccept={(item) =>
                    item ? setAccepting({ offer: row.offer, item }) : setPicking({ offer: row.offer, collection: row.collection })
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-[11px] text-ink-mute">Collection offers can be accepted with any item held from that collection.</p>

      {picking && !accepting && (
        <PickItemDialog
          collection={picking.collection}
          tokenIds={(owned ?? []).filter((o) => sameAddress(o.collection.address, picking.collection.address)).map((o) => o.tokenId)}
          onClose={() => setPicking(null)}
          onPick={(item) => setAccepting({ offer: picking.offer, item })}
        />
      )}
      {accepting && (
        <AcceptOfferDialog
          open
          offer={accepting.offer}
          item={accepting.item}
          onClose={() => {
            setAccepting(null);
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}

/** Offer vs the collection floor, both in ETH. */
function FloorDifference({ offer, collection }: { offer: MarketOffer; collection: MarketCollection }) {
  const { floor } = useCollectionOrderSummary(collection.address);
  const ethPerAriwa = useAriwaEthRate();
  const value = toEthValue(offer.price, offer.currency, ethPerAriwa);
  if (!floor || value === undefined || floor.ethValue === 0n) return <span className="text-ink-faint">—</span>;
  const bps = Number(((value - floor.ethValue) * 10_000n) / floor.ethValue);
  if (bps === 0) return <span className="text-ink-soft">At floor</span>;
  const pct = Math.abs(bps) / 100;
  const label = `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}% ${bps > 0 ? "above" : "below"}`;
  return <span className={bps > 0 ? "font-semibold text-success-ink" : "text-ink-soft"}>{label}</span>;
}

function ReceivedOfferRow({
  row,
  now,
  isSelf,
  viewer,
  onAccept,
}: {
  row: ReceivedOffer;
  now: number;
  isSelf: boolean;
  viewer?: Address;
  /** With an item for item offers; without one for collection offers (pick a token first). */
  onAccept: (item?: DialogItem) => void;
}) {
  const { registry } = useCurrencies();
  const { offer, collection, tokenId } = row;
  const syncing = useMarketSyncing();
  const isItemOffer = tokenId !== undefined;
  const manifest = useCollectionManifest(isItemOffer ? collection : undefined);
  const { meta } = useTokenMeta(isItemOffer ? collection : undefined, tokenId, manifest.data, manifest.isError);

  return (
    <tr className="border-b border-ink/[0.05] last:border-0">
      <td className="max-w-[260px] px-4 py-2.5">
        {isItemOffer ? (
          <ItemThumb collection={collection} tokenId={tokenId} />
        ) : (
          <CollectionThumb collection={collection} note={`Collection offer · ${offer.quantity} left`} />
        )}
      </td>
      <td className="px-4 py-3 font-semibold text-ink"><PriceTag amount={offer.price} currency={currencyOf(registry, offer.currency)} /></td>
      <td className="px-4 py-3"><FloorDifference offer={offer} collection={collection} /></td>
      <td className="px-4 py-3 text-ink-soft">{timeLeft(offer.expiry, now)}</td>
      <td className="px-4 py-3"><AddressLink address={offer.bidder} viewer={viewer} /></td>
      <td className="px-4 py-3 text-right">
        {isSelf && (
          <div className="flex flex-col items-end gap-1">
            <PointsReward collection={collection} activity="sell" variant="line" />
            <button
              type="button"
              disabled={syncing}
              onClick={() => onAccept(isItemOffer ? toDialogItem(collection, tokenId, meta) : undefined)}
              className="btn-ink h-8! px-3! text-[11px]!"
            >
              {syncing && <Loader2 className="mr-1.5 inline size-3 animate-spin" />}
              Accept
            </button>
          </div>
        )}
      </td>
    </tr>
  );
}

function PickItemDialog({
  collection,
  tokenIds,
  onClose,
  onPick,
}: {
  collection: MarketCollection;
  tokenIds: bigint[];
  onClose: () => void;
  onPick: (item: DialogItem) => void;
}) {
  const manifest = useCollectionManifest(collection);
  return (
    <Modal open onClose={onClose} title="Choose an item to sell" eyebrow="Accept collection offer">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {tokenIds.map((tokenId) => (
          <PickTile
            key={tokenId.toString()}
            item={toDialogItem(collection, tokenId, manifestTokenMeta(collection, manifest.data, tokenId))}
            onPick={onPick}
          />
        ))}
      </div>
    </Modal>
  );
}
