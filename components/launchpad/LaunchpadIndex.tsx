"use client";

import type { ReactNode } from "react";
import { useReadContracts } from "wagmi";
import Link from "@/components/ui/link";
import { NftImage, Skeleton } from "@/components/marketplace/ui";
import { AriwaNFTABI, LAUNCHPAD_NFT_ADDRESS, giwaSepolia } from "@/lib/contracts";
import type { LaunchpadDrop } from "@/lib/launchpad/drops";
import { countdown, priceLabel, useDrops, useLaunchInfo, useNow } from "@/lib/launchpad/hooks";
import { PHASE_LABELS, dropState } from "@/lib/launchpad/schedule";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import { DropStatusPill } from "./DropStatusPill";
import { MintProgress, dropStatus } from "./DropParts";
import { LaunchpadCta } from "./LaunchpadCta";
import type { DropStatus } from "./launchpad-format";

/** /launchpad: every collection, each linking to its own mint page. */
export function LaunchpadIndex() {
  const drops = useDrops();
  return (
    <>
      <section className="section-shell pb-12 pt-10 sm:pt-14">
        <p className="eyebrow">Launchpad</p>
        <h1 className="display mt-4 text-[clamp(2.1rem,5vw,3.4rem)] text-ink">Mint new collections on GIWA.</h1>
        <div className="mt-9 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {drops.isLoading && [0, 1].map((key) => <Skeleton key={key} className="aspect-[4/5] rounded-[26px]" />)}
          {drops.data?.map((drop) => <DropCard key={drop.id} drop={drop} />)}
          <AriwaCard />
        </div>
        {drops.isError && (
          <p className="mt-6 text-[12px] text-ink-soft">
            Some collections could not be loaded.{" "}
            <button type="button" onClick={() => void drops.refetch()} className="font-semibold text-iris-deep hover:underline">
              Try again
            </button>
          </p>
        )}
      </section>
      <LaunchpadCta />
    </>
  );
}

function DropCard({ drop }: { drop: LaunchpadDrop }) {
  const { data: info, isError } = useLaunchInfo(drop.contract_address);
  const now = useNow();
  const state = info && dropState(info, now);

  let line: string | undefined;
  if (info && state?.status === "upcoming") {
    line = `${PHASE_LABELS[state.phase.kind]} starts in ${countdown(state.phase.startsAt - now)}`;
  } else if (info && state?.status === "live") {
    line = `${priceLabel(state.phase.price, info.paymentToken)} · ends in ${countdown(state.phase.endsAt - now)}`;
  }

  return (
    <Card
      href={`/launchpad/${drop.slug}`}
      name={drop.name}
      description={drop.description}
      image={resolveMediaUrl(drop.image_url)}
      status={dropStatus(state, isError)}
      line={line}
    >
      {info && <MintProgress minted={info.totalMinted} supply={info.maxSupply} />}
    </Card>
  );
}

/** ARIWA's own drop runs on the earlier AriwaNFT contract, with its own page. */
function AriwaCard() {
  const read = <T extends "totalMinted" | "maxSupply" | "publicMintOpen">(functionName: T) =>
    ({ address: LAUNCHPAD_NFT_ADDRESS, chainId: giwaSepolia.id, abi: AriwaNFTABI, functionName }) as const;
  const { data } = useReadContracts({
    contracts: [read("totalMinted"), read("maxSupply"), read("publicMintOpen")],
    query: { enabled: Boolean(LAUNCHPAD_NFT_ADDRESS) },
  });
  const [minted, supply, open] = [data?.[0].result, data?.[1].result, data?.[2].result];

  let status: DropStatus = { label: "Syncing", tone: "loading", detail: "" };
  if (minted !== undefined && supply !== undefined) {
    if (minted >= supply) status = { label: "Sold out", tone: "soldout", detail: "" };
    else status = open ? { label: "Live", tone: "live", detail: "" } : { label: "Closed", tone: "closed", detail: "" };
  }

  return (
    <Card
      href="/launchpad/ariwa"
      name="ARIWA"
      description="ARIWA's first drop. 2,222 soft residents with on-chain supply."
      image="/art/nft/1.png"
      status={status}
    >
      {minted !== undefined && supply !== undefined && <MintProgress minted={minted} supply={supply} />}
    </Card>
  );
}

function Card({
  href, name, description, image, status, line, children,
}: {
  href: string;
  name: string;
  description: string;
  image: string | undefined;
  status: DropStatus;
  line?: string;
  children?: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="ui-container group flex flex-col overflow-hidden rounded-[26px] transition duration-300 hover:-translate-y-1"
    >
      <NftImage sources={[image]} alt={`${name} artwork`} className="aspect-square w-full" />
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="truncate font-header text-[19px] font-extrabold tracking-[-0.03em] text-ink">{name}</h2>
          <DropStatusPill status={status} />
        </div>
        <p className="line-clamp-2 text-[12px] leading-5 text-ink-soft">{description}</p>
        <div className="mt-auto space-y-3">
          {line && <p className="tabular font-mono text-[10.5px] text-ink">{line}</p>}
          {children}
        </div>
      </div>
    </Link>
  );
}
