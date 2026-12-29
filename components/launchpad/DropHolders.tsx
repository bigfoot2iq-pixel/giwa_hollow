"use client";

import { memo } from "react";
import type { Address } from "viem";
import { AddressLink, EmptyState, Skeleton } from "@/components/marketplace/ui";
import type { TokenHolder } from "@/lib/launchpad/hooks";
import { formatCount } from "@/lib/marketplace/format";
import { ExplorerError, ExplorerLink } from "./DropActivity";

/** The wallets with the most NFTs, and their share of what is minted. */
export const DropHolders = memo(function DropHolders({
  address, holders, owners, minted, isLoading, viewer,
}: {
  address: Address;
  /** Largest first; one page of the explorer's list. */
  holders: TokenHolder[] | undefined;
  owners: number | undefined;
  minted: number;
  isLoading: boolean;
  viewer?: Address;
}) {
  if (!holders) return isLoading ? <Skeleton className="h-64 rounded-[22px]" /> : <ExplorerError what="holders" />;
  if (!holders.length) return <EmptyState title="No holders yet" body="Wallets show up here once they own an NFT." />;
  return (
    <>
      <div className="ui-container overflow-x-auto rounded-[22px]">
        <table className="w-full whitespace-nowrap text-left text-[12.5px]">
          <thead className="border-b border-ink/[0.08] text-[11px] text-ink-mute">
            <tr>
              <th scope="col" className="w-12 py-3 pl-5 font-medium">#</th>
              <th scope="col" className="px-5 py-3 font-medium">Wallet</th>
              <th scope="col" className="px-5 py-3 text-right font-medium">NFTs</th>
              <th scope="col" className="px-5 py-3 text-right font-medium">Share</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink/[0.06]">
            {holders.map((holder, index) => {
              // The two sources can be a block apart, so never show over 100%.
              const share = minted > 0 ? Math.min(100, (holder.count / minted) * 100) : 0;
              return (
                <tr key={holder.address}>
                  <td className="tabular py-3 pl-5 text-ink-mute">{index + 1}</td>
                  <td className="px-5 py-3"><AddressLink address={holder.address} viewer={viewer} /></td>
                  <td className="tabular px-5 py-3 text-right font-semibold text-ink">{formatCount(holder.count)}</td>
                  <td className="px-5 py-3">
                    <span className="flex items-center justify-end gap-3">
                      <span className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-ink/[0.07] sm:block" aria-hidden>
                        <span className="block h-full rounded-full bg-iris" style={{ width: `${share}%` }} />
                      </span>
                      <span className="tabular w-12 text-right text-ink-soft">{share.toFixed(1)}%</span>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {owners !== undefined && owners > holders.length && (
        <ExplorerLink address={address} tab="holders">{`Top ${holders.length} shown. All holders on GIWA Explorer`}</ExplorerLink>
      )}
    </>
  );
});
