"use client";

/**
 * The collection page's "Your items" tab: the connected wallet's holdings,
 * listings and offers for this one collection, without leaving the page.
 */

import { useState, type ReactNode } from "react";
import Link from "@/components/ui/link";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import type { Address } from "viem";
import { ArrowUpRight, HandCoins, Layers, Wallet } from "lucide-react";
import { NATIVE_CURRENCY } from "@/lib/marketplace/config";
import { sameAddress } from "@/lib/marketplace/format";
import { currencyOf, useCurrencies } from "@/lib/marketplace/hooks/collections";
import { useBidderOffers, useOffersReceived, useSellerListings } from "@/lib/marketplace/hooks/orders";
import type { MarketCollection, MarketListing } from "@/lib/marketplace/types";
import { CollectedPanel, ListingsPanel, OffersMadePanel, OffersReceivedPanel, type Holding } from "./AccountPanels";
import { PointsReward } from "./PointsReward";
import { EmptyState, PriceTag, Segmented } from "./ui";

type View = "items" | "listings" | "received" | "made";

interface YourItemsProps {
  collection: MarketCollection;
  viewer?: Address;
  owned?: Holding[];
  ownedLoading: boolean;
  ownedError: boolean;
  /** Collection floor (lowest listing by ETH value). */
  floor?: { listing: MarketListing; ethValue: bigint };
  onMakeOffer: () => void;
  onBrowse: () => void;
}

export function YourItemsPanel(props: YourItemsProps) {
  const { openConnectModal } = useConnectModal();
  if (!props.viewer) {
    return (
      <EmptyState
        icon={<Wallet className="size-5" />}
        title="Connect to see your items"
        body={`Your ${props.collection.meta.name} items, listings and offers show up here.`}
        action={<button type="button" onClick={() => openConnectModal?.()} className="btn-ink h-11! px-5! text-[12px]!">Connect wallet</button>}
      />
    );
  }
  // Keyed so switching wallets resets the sub-view and any selection.
  return <YourItemsScreen key={props.viewer} {...props} viewer={props.viewer} />;
}

function YourItemsScreen({
  collection,
  viewer,
  owned,
  ownedLoading,
  ownedError,
  floor,
  onMakeOffer,
  onBrowse,
}: YourItemsProps & { viewer: Address }) {
  const { registry } = useCurrencies();
  const [view, setView] = useState<View>("items");
  const sellerListings = useSellerListings(viewer);
  const bidderOffers = useBidderOffers(viewer);
  const received = useOffersReceived(viewer, owned);

  const listings = sellerListings.data?.filter((l) => sameAddress(l.collection, collection.address));
  const activeListings = (listings ?? []).filter((l) => l.valid);
  const offersMade = bidderOffers.data?.filter((o) => sameAddress(o.collection, collection.address));
  const collections = [collection];
  const held = owned?.length ?? 0;
  const top = received.rows[0]?.offer;
  const eth = currencyOf(registry, NATIVE_CURRENCY);

  const stats: { label: string; value: ReactNode; hint?: string }[] = [
    { label: "Owned", value: ownedLoading ? "…" : held },
    { label: "Listed", value: sellerListings.isLoading ? "…" : activeListings.length },
    {
      label: "Est. value",
      hint: "Items held × collection floor",
      value: floor && held > 0 ? <PriceTag amount={floor.ethValue * BigInt(held)} currency={eth} /> : "—",
    },
    {
      label: "Best offer",
      hint: "Highest offer you can accept right now",
      value: top ? <PriceTag amount={top.price} currency={currencyOf(registry, top.currency)} /> : received.isLoading ? "…" : "—",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} title={stat.hint} className="rounded-2xl border border-ink/[0.08] bg-paper/60 px-4 py-3">
            <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">{stat.label}</p>
            <div className="mt-1 font-header text-lg font-extrabold tabular-nums text-ink">{stat.value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          label="Your items"
          value={view}
          onChange={setView}
          options={[
            { id: "items", label: "Items", count: owned?.length },
            { id: "listings", label: "Listings", count: listings?.length },
            { id: "received", label: "Offers received", count: owned === undefined || received.isLoading ? undefined : received.rows.length },
            { id: "made", label: "Offers made", count: offersMade?.length },
          ]}
        />
        <Link href="/profile" className="inline-flex items-center gap-1 text-[12px] font-semibold text-ink-soft hover:text-iris-deep">
          All your collections <ArrowUpRight className="size-3.5" />
        </Link>
      </div>

      {view === "items" && (
        <CollectedPanel
          owned={owned}
          isLoading={ownedLoading}
          isError={ownedError}
          collections={collections}
          listings={activeListings}
          isSelf
          viewer={viewer}
          flat
          empty={
            <EmptyState
              icon={<Layers className="size-5" />}
              title={`No ${collection.meta.name} in this wallet`}
              body="Buy one from the listings, or make a collection offer that any holder can accept."
              action={
                <div className="flex flex-col items-center gap-2">
                  <div className="flex flex-wrap justify-center gap-2">
                    <button type="button" onClick={onBrowse} className="btn-ink h-11! px-5! text-[12px]!">Browse items</button>
                    {collection.enabled && (
                      <button type="button" onClick={onMakeOffer} className="btn-soft h-11! px-5! text-[12px]!">
                        <HandCoins className="size-4" />
                        Make collection offer
                      </button>
                    )}
                  </div>
                  <PointsReward collection={collection} activity="collection_offer" variant="line" />
                </div>
              }
            />
          }
        />
      )}
      {view === "listings" && (
        <ListingsPanel
          listings={listings}
          isLoading={sellerListings.isLoading}
          collections={collections}
          isSelf
          emptyAction={
            held > 0 ? (
              <button type="button" onClick={() => setView("items")} className="btn-ink h-11! px-5! text-[12px]!">List an item</button>
            ) : undefined
          }
        />
      )}
      {view === "received" && (
        <OffersReceivedPanel
          rows={received.rows}
          isLoading={ownedLoading || received.isLoading}
          isError={ownedError || received.isError}
          owned={owned}
          isSelf
          viewer={viewer}
        />
      )}
      {view === "made" && (
        <OffersMadePanel
          offers={offersMade}
          isLoading={bidderOffers.isLoading}
          collections={collections}
          isSelf
          emptyAction={
            collection.enabled ? (
              <div className="flex flex-col items-center gap-2">
                <button type="button" onClick={onMakeOffer} className="btn-ink h-11! px-5! text-[12px]!">Make collection offer</button>
                <PointsReward collection={collection} activity="collection_offer" variant="line" />
              </div>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
