"use client";

import { useAccount } from "wagmi";
import { useMarketCollections } from "@/lib/marketplace/hooks/collections";
import { MarketActivity } from "./ActivityTable";

/** Every collection's sales, listings and offers in one table. */
export function ActivityView() {
  const { address } = useAccount();
  const { data: collections } = useMarketCollections();
  return (
    <div className="page-shell !pt-8">
      <p className="eyebrow">Live</p>
      <h1 className="display mt-3 text-[clamp(1.8rem,3.4vw,2.6rem)] text-ink">Marketplace activity</h1>
      <p className="mt-2 text-[12px] text-ink-mute">The newest sales, listings and offers across every collection.</p>
      <div className="mt-6">
        <MarketActivity collections={collections ?? []} viewer={address} />
      </div>
    </div>
  );
}
