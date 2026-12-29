"use client";

import { useState } from "react";
import type { Address } from "viem";
import { Coins, Loader2 } from "lucide-react";
import { ActivityTable } from "@/components/marketplace/ActivityTable";
import {
  CollectedPanel,
  ListingsPanel,
  OffersMadePanel,
  OffersReceivedPanel,
} from "@/components/marketplace/AccountPanels";
import { Tabs } from "@/components/marketplace/ui";
import { NewTag } from "@/components/ui/new-tag";
import { formatAmount } from "@/lib/marketplace/format";
import { formatPoints } from "@/lib/marketplace/points";
import { useMarketCollections } from "@/lib/marketplace/hooks/collections";
import { useMarketplacePoints } from "@/lib/marketplace/hooks/points";
import {
  useBidderOffers,
  useOffersReceived,
  usePendingProceeds,
  useSellerListings,
} from "@/lib/marketplace/hooks/orders";
import { useOwnedTokens } from "@/lib/marketplace/hooks/tokens";
import { useMarketActivity } from "@/lib/marketplace/hooks/activity";
import { marketStep, useTxFlow } from "@/lib/marketplace/hooks/flow";
import type { MarketCollection } from "@/lib/marketplace/types";
import { NftEmpty } from "./AriwaNfts";
import { LaunchpadNfts, useLaunchpadHoldings } from "./LaunchpadNfts";

type Tab = "collected" | "listings" | "offers-made" | "offers-received" | "activity";

/**
 * A wallet's marketplace life: the NFTs it holds (listable from here), its
 * listings, offers made and received, activity and unclaimed sale proceeds.
 */
export function ProfileMarketplace({
  target,
  isSelf,
  viewer,
}: {
  target: Address;
  isSelf: boolean;
  viewer?: Address;
}) {
  const { data: collections } = useMarketCollections();
  const [tab, setTab] = useState<Tab>("collected");
  const owned = useOwnedTokens(target, collections);
  const launchpad = useLaunchpadHoldings(target, collections);
  const itemCount = owned.data && owned.data.length + launchpad.reduce((sum, group) => sum + group.tokenIds.length, 0);
  const sellerListings = useSellerListings(target);
  const bidderOffers = useBidderOffers(target);
  // Offers received can fan out into one multicall per 100 held tokens plus
  // every held collection's offer book; defer it until that tab is opened.
  const received = useOffersReceived(target, owned.data, { enabled: tab === "offers-received" });
  const pending = usePendingProceeds(isSelf ? target : undefined);
  const points = useMarketplacePoints(target);
  const flow = useTxFlow();

  const activeListings = (sellerListings.data ?? []).filter((l) => l.valid);
  const openOffers = bidderOffers.data ?? [];

  return (
    <section className="mt-12 sm:mt-14" aria-labelledby="profile-market-title">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="eyebrow">Marketplace</p>
          <h2
            id="profile-market-title"
            className="display mt-3 text-[clamp(1.8rem,3.6vw,2.6rem)] text-ink"
          >
            {isSelf ? "Your NFTs" : "Collected NFTs"}
          </h2>
          <p className="mt-2.5 max-w-xl text-[12.5px] leading-6 text-ink-soft">
            {isSelf
              ? "List what you hold, manage your listings and answer offers."
              : "What this wallet holds, lists and offers on the ARIWA marketplace."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { label: "Items", value: itemCount },
            { label: "Listed", value: activeListings.length },
            { label: "Offers", value: openOffers.length },
            {
              label: "Points",
              value: points.data?.wallet ? formatPoints(points.data.wallet.total) : undefined,
              isNew: true,
            },
          ].map(({ label, value, isNew }) => (
            <div
              key={label}
              className="rounded-2xl border border-ink/[0.08] bg-paper/60 px-4 py-2.5 text-center"
            >
              <p className="flex items-center justify-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                {label}
                {isNew && <NewTag className="px-1.5 py-[2px] text-[8px] tracking-[0.1em]" />}
              </p>
              <p className="mt-0.5 font-header text-lg font-extrabold text-ink">{value ?? "—"}</p>
            </div>
          ))}
        </div>
      </div>

      {isSelf && pending.data !== undefined && pending.data > 0n && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-success/25 bg-success/[0.06] px-5 py-4">
          <p className="flex items-center gap-2 text-[12.5px] text-ink">
            <Coins className="size-4 text-success" />
            {formatAmount(pending.data)} ETH from sales is waiting for you.
          </p>
          <button
            type="button"
            disabled={flow.running}
            onClick={() =>
              flow.run([marketStep("withdraw", "Withdraw proceeds", "withdrawPending", [])], {
                success: "Proceeds withdrawn.",
              })
            }
            className="btn-ink h-10! px-4! text-[12px]!"
          >
            {flow.running ? <Loader2 className="size-3.5 animate-spin" /> : null}
            Withdraw
          </button>
        </div>
      )}

      <Tabs
        className="mt-8"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "collected", label: "Collected", count: itemCount },
          { id: "listings", label: "Listings", count: sellerListings.data?.length },
          { id: "offers-made", label: "Offers made", count: openOffers.length },
          {
            id: "offers-received",
            label: "Offers received",
            count: owned.data === undefined || !received.fetched ? undefined : received.rows.length,
          },
          { id: "activity", label: "Activity" },
        ]}
      />

      <div className="mt-6">
        {tab === "collected" && (
          <>
            <CollectedPanel
              owned={owned.data}
              isLoading={owned.isLoading}
              isError={owned.isError}
              collections={collections ?? []}
              listings={activeListings}
              isSelf={isSelf}
              viewer={viewer}
              empty={launchpad.length ? <></> : isSelf ? <NftEmpty /> : undefined}
            />
            <LaunchpadNfts groups={launchpad} />
          </>
        )}
        {tab === "listings" && (
          <ListingsPanel
            listings={sellerListings.data}
            isLoading={sellerListings.isLoading}
            collections={collections ?? []}
            isSelf={isSelf}
          />
        )}
        {tab === "offers-made" && (
          <OffersMadePanel
            offers={bidderOffers.data}
            isLoading={bidderOffers.isLoading}
            collections={collections ?? []}
            isSelf={isSelf}
          />
        )}
        {tab === "offers-received" && (
          <OffersReceivedPanel
            rows={received.rows}
            isLoading={owned.isLoading || received.isLoading || !received.fetched}
            isError={owned.isError || received.isError}
            owned={owned.data}
            isSelf={isSelf}
            viewer={viewer}
          />
        )}
        {tab === "activity" && (
          <WalletActivity target={target} collections={collections ?? []} viewer={viewer} />
        )}
      </div>
    </section>
  );
}

function WalletActivity({
  target,
  collections,
  viewer,
}: {
  target: Address;
  collections: MarketCollection[];
  viewer?: Address;
}) {
  const activity = useMarketActivity({ account: target });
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
