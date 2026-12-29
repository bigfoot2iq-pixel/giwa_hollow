"use client";

import type { Address } from "viem";
import { DropNftGrid, NftSection } from "@/components/launchpad/DropNfts";
import { dropCollection, useDrops } from "@/lib/launchpad/hooks";
import { sameAddress } from "@/lib/marketplace/format";
import { useOwnedTokens } from "@/lib/marketplace/hooks/tokens";
import type { MarketCollection } from "@/lib/marketplace/types";

/**
 * What a wallet holds from launchpad collections that are not on the
 * marketplace. The ones that are already appear with its other items.
 */
export function useLaunchpadHoldings(wallet: Address, listed: MarketCollection[] | undefined) {
  const drops = useDrops();
  const collections = listed
    ? (drops.data ?? []).map(dropCollection).filter((drop) => !listed.some((entry) => sameAddress(entry.address, drop.address)))
    : [];
  const { data: owned } = useOwnedTokens(wallet, collections);
  return collections
    .map((collection) => ({
      collection,
      tokenIds: (owned ?? []).filter((token) => sameAddress(token.collection.address, collection.address)).map((token) => token.tokenId),
    }))
    .filter((group) => group.tokenIds.length > 0);
}

export function LaunchpadNfts({ groups }: { groups: ReturnType<typeof useLaunchpadHoldings> }) {
  return groups.map(({ collection, tokenIds }) => (
    <NftSection key={collection.address} title={collection.meta.name} note={`${tokenIds.length} from the launchpad`}>
      <DropNftGrid collection={collection} tokenIds={tokenIds} />
    </NftSection>
  ));
}
