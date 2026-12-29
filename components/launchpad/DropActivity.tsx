"use client";

import { memo, useState } from "react";
import { ArrowRightLeft, ArrowUpRight, Sparkles } from "lucide-react";
import { zeroAddress, type Address } from "viem";
import { AddressLink, EmptyState, NftImage, Skeleton } from "@/components/marketplace/ui";
import type { TokenTransfer } from "@/lib/launchpad/hooks";
import { EXPLORER_URL } from "@/lib/marketplace/config";
import { timeAgo } from "@/lib/marketplace/format";
import { txUrl } from "@/lib/marketplace/hooks/flow";
import type { MarketCollection } from "@/lib/marketplace/types";
import { cn } from "@/lib/utils/cn";
import { NftViewer, useDropNft } from "./DropNfts";

const PAGE = 10;

/** Mints and transfers, newest first. */
export const DropActivity = memo(function DropActivity({
  collection, transfers, isError, viewer,
}: {
  collection: MarketCollection;
  transfers: TokenTransfer[] | undefined;
  isError: boolean;
  viewer?: Address;
}) {
  const [count, setCount] = useState(PAGE);
  const [open, setOpen] = useState<bigint | null>(null);

  if (!transfers) {
    return isError ? <ExplorerError what="activity" /> : <Skeleton className="h-64 rounded-[22px]" />;
  }
  if (!transfers.length) return <EmptyState title="No activity yet" body="Mints and transfers show up here as they happen." />;
  return (
    <>
      <div className="ui-container overflow-x-auto rounded-[22px]">
        <table className="w-full whitespace-nowrap text-left text-[12.5px]">
          <thead className="border-b border-ink/[0.08] text-[11px] text-ink-mute">
            <tr>
              <th scope="col" className="px-5 py-3 font-medium">Event</th>
              <th scope="col" className="px-5 py-3 font-medium">Item</th>
              <th scope="col" className="px-5 py-3 font-medium">From</th>
              <th scope="col" className="px-5 py-3 font-medium">To</th>
              <th scope="col" className="px-5 py-3 text-right font-medium">Time</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink/[0.06]">
            {transfers.slice(0, count).map((transfer) => {
              const isMint = transfer.from === zeroAddress;
              const Icon = isMint ? Sparkles : ArrowRightLeft;
              return (
                <tr key={`${transfer.hash}-${transfer.logIndex}`}>
                  <td className="px-5 py-3">
                    <span className="inline-flex items-center gap-2 font-semibold text-ink">
                      <span className={cn("flex size-7 items-center justify-center rounded-lg", isMint ? "bg-butter text-butter-ink" : "bg-peach text-peach-ink")}>
                        <Icon className="size-3.5" />
                      </span>
                      {isMint ? "Mint" : "Transfer"}
                    </span>
                  </td>
                  <td className="px-5 py-2">
                    <ItemButton collection={collection} tokenId={transfer.tokenId} onOpen={() => setOpen(transfer.tokenId)} />
                  </td>
                  <td className="px-5 py-3"><AddressLink address={isMint ? null : transfer.from} viewer={viewer} /></td>
                  <td className="px-5 py-3"><AddressLink address={transfer.to} viewer={viewer} /></td>
                  <td className="px-5 py-3 text-right">
                    <a href={txUrl(transfer.hash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-ink-soft hover:text-iris">
                      {timeAgo(transfer.timestamp)} <ArrowUpRight className="size-3" />
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {count < transfers.length ? (
        <button type="button" onClick={() => setCount(count + PAGE)} className="btn-soft mx-auto mt-6 flex h-11 px-6 text-[11px]">
          Show more
        </button>
      ) : (
        <ExplorerLink address={collection.address} tab="token_transfers">All activity on GIWA Explorer</ExplorerLink>
      )}
      {open !== null && <NftViewer collection={collection} tokenId={open} onClose={() => setOpen(null)} />}
    </>
  );
});

function ItemButton({ collection, tokenId, onOpen }: { collection: MarketCollection; tokenId: bigint; onOpen: () => void }) {
  const { name, image } = useDropNft(collection, tokenId);
  return (
    <button type="button" onClick={onOpen} className="flex items-center gap-2.5 font-semibold text-ink transition hover:text-iris-deep">
      <NftImage resized {...image} alt="" className="size-10 shrink-0 rounded-lg" />
      <span className="max-w-40 truncate">{name}</span>
    </button>
  );
}

export function ExplorerError({ what }: { what: string }) {
  return <EmptyState title={`The ${what} could not be loaded`} body="GIWA Explorer did not answer. This page keeps trying." />;
}

export function ExplorerLink({ address, tab, children }: { address: Address; tab: string; children: string }) {
  return (
    <p className="mt-5 text-center">
      <a
        href={`${EXPLORER_URL}/token/${address}?tab=${tab}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-iris-deep hover:underline"
      >
        {children} <ArrowUpRight className="size-3" />
      </a>
    </p>
  );
}
