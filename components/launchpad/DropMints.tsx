"use client";

import { ArrowUpRight } from "lucide-react";
import type { Address } from "viem";
import { AddressLink } from "@/components/marketplace/ui";
import type { MintEvent } from "@/lib/launchpad/hooks";
import { timeAgo } from "@/lib/marketplace/format";
import { txUrl } from "@/lib/marketplace/hooks/flow";

/** Who minted lately, newest first. */
export function DropMints({ mints, viewer }: { mints: MintEvent[]; viewer?: Address }) {
  if (!mints.length) return null;
  return (
    <section className="mt-12">
      <h3 className="font-header text-[16px] font-extrabold tracking-[-0.02em] text-ink">Live mints</h3>
      <div className="ui-container mt-4 overflow-x-auto rounded-[22px]">
        <table className="w-full text-left text-[12.5px]">
          <thead className="border-b border-ink/[0.08] text-[11px] text-ink-mute">
            <tr>
              <th scope="col" className="px-5 py-3 font-medium">Minter</th>
              <th scope="col" className="px-5 py-3 text-right font-medium">Quantity</th>
              <th scope="col" className="px-5 py-3 text-right font-medium">Time</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink/[0.06]">
            {mints.map((mint) => (
              <tr key={`${mint.hash}-${mint.minter}`}>
                <td className="px-5 py-3"><AddressLink address={mint.minter} viewer={viewer} /></td>
                <td className="tabular px-5 py-3 text-right text-ink">{mint.quantity}</td>
                <td className="px-5 py-3 text-right">
                  <a href={txUrl(mint.hash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-ink-soft hover:text-iris">
                    {timeAgo(mint.timestamp)} <ArrowUpRight className="size-3" />
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
