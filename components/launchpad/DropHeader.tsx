"use client";

import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import Link from "@/components/ui/link";
import { CollectionAvatar, CopyButton, NftImage, Skeleton, Stat } from "@/components/marketplace/ui";
import { EXPLORER_URL } from "@/lib/marketplace/config";
import { formatCount, sameAddress, shortAddress } from "@/lib/marketplace/format";
import { useMarketCollections } from "@/lib/marketplace/hooks/collections";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import type { LaunchpadDrop } from "@/lib/launchpad/drops";
import { priceLabel } from "@/lib/launchpad/hooks";
import type { DropPhase, LaunchInfo } from "@/lib/launchpad/schedule";
import { DropStatusPill } from "./DropStatusPill";
import { DropLinks } from "./DropParts";
import type { DropStatus } from "./launchpad-format";

/** Banner, identity and key numbers, laid out like the marketplace's collection header. */
export function DropHeader({
  drop, info, status, phase, owners,
}: {
  drop: LaunchpadDrop;
  info: LaunchInfo | undefined;
  status: DropStatus;
  /** The phase the price comes from: the open one, or the next. */
  phase: DropPhase | undefined;
  owners: number | undefined;
}) {
  const contract = drop.contract_address!;
  const image = resolveMediaUrl(drop.image_url);
  const banner = resolveMediaUrl(drop.banner_url);
  const { data: listed } = useMarketCollections();
  const market = listed?.find((entry) => sameAddress(entry.address, contract));
  const value = (content: ReactNode) => (info ? content : <Skeleton className="h-5 w-14" />);

  return (
    <header>
      <div className="relative overflow-hidden rounded-[30px] border border-ink/10">
        {/* Without a banner the cover stands in, blurred so it reads as a backdrop. */}
        <NftImage
          resized
          sources={[banner ?? image]}
          alt=""
          eager
          className="h-[260px] w-full sm:h-[300px]"
          imgClassName={banner ? undefined : "scale-125 blur-2xl"}
        />
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(29,24,38,0.1)_0%,rgba(29,24,38,0.25)_40%,rgba(29,24,38,0.85)_100%)]" />
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-4 p-5 sm:p-7">
          <div className="flex min-w-0 items-end gap-4">
            <NftImage resized eager sources={[image]} alt="" className="size-20 shrink-0 rounded-[22px] border-4 border-white/80 sm:size-24" />
            <div className="min-w-0 pb-1 text-white">
              <h1 className="font-header text-[clamp(1.6rem,4vw,2.6rem)] font-extrabold leading-none tracking-[-0.04em]">{drop.name}</h1>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-[10px] tracking-[0.06em] text-white/85">
                <DropStatusPill status={status} className="bg-paper!" />
                <span>GIWA Sepolia</span>
                <span>ERC-721</span>
                <span className="inline-flex items-center gap-1">
                  {shortAddress(contract)}
                  <CopyButton value={contract} label="Copy contract address" />
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <DropLinks drop={drop} />
            <a
              href={`${EXPLORER_URL}/token/${contract}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="View contract on GIWA Explorer"
              title="View contract on GIWA Explorer"
              className="inline-flex size-9 items-center justify-center rounded-full border border-ink/10 bg-paper/85 text-ink-soft transition hover:bg-paper hover:text-iris"
            >
              <ArrowUpRight className="size-3.5" />
            </a>
          </div>
        </div>
      </div>

      <div className="ui-container mt-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-5 rounded-[24px] px-5 py-5 sm:px-6">
        <div className="grid flex-1 grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
          <Stat label="Mint price">{value(phase && info ? priceLabel(phase.price, info.paymentToken) : "—")}</Stat>
          <Stat label="Items">{value(formatCount(info?.maxSupply))}</Stat>
          <Stat label="Minted">{value(formatCount(info?.totalMinted))}</Stat>
          <Stat label="Owners">{value(owners === undefined ? "—" : formatCount(owners))}</Stat>
        </div>
        {market && <Link href={`/marketplace/${market.slug}`} className="btn-ink h-11 px-5 text-[11px]">Buy on the marketplace</Link>}
      </div>
    </header>
  );
}
