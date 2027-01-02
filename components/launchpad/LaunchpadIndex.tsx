"use client";

import { useState, type ReactNode } from "react";
import { useReadContracts } from "wagmi";
import Link from "@/components/ui/link";
import { EmptyState, NftImage, Skeleton } from "@/components/marketplace/ui";
import { AriwaNFTABI, LAUNCHPAD_NFT_ADDRESS, giwaSepolia } from "@/lib/contracts";
import { LaunchpadCollectionABI } from "@/lib/contracts/LaunchpadCollectionABI";
import { defaultDropTab, dropListing, dropTab, type DropTab, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { countdown, priceLabel, useDrops, useNow } from "@/lib/launchpad/hooks";
import { PHASE_LABELS, dropState, type DropState, type LaunchInfo } from "@/lib/launchpad/schedule";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import { cn } from "@/lib/utils/cn";
import { DropStatusPill } from "./DropStatusPill";
import { MintProgress, dropStatus } from "./DropParts";
import { LaunchpadCta } from "./LaunchpadCta";
import type { DropStatus } from "./launchpad-format";

const TABS: { id: DropTab; label: string; empty: string }[] = [
  { id: "open", label: "Open", empty: "No collections are open right now" },
  { id: "upcoming", label: "Upcoming", empty: "No upcoming collections" },
  { id: "soldout", label: "Sold out", empty: "Nothing has sold out yet" },
  { id: "ended", label: "Ended", empty: "No collections have ended yet" },
];

/** Cards in the first row on a wide screen: their art loads ahead of the rest. */
const FIRST_ROW = 3;

/** /launchpad: every collection by status, each linking to its own mint page. */
export function LaunchpadIndex() {
  const [picked, setPicked] = useState<DropTab>();
  const drops = useDrops();
  const list = drops.data ?? [];
  // Read together, because the supply and schedule decide which tab a collection is in.
  const infos = useReadContracts({
    contracts: list.map(
      (drop) =>
        ({ address: drop.contract_address!, chainId: giwaSepolia.id, abi: LaunchpadCollectionABI, functionName: "launchInfo" }) as const,
    ),
    query: { enabled: list.length > 0 },
  });
  const ariwa = useAriwaDrop();
  const now = useNow();
  const loading = drops.isLoading || infos.isLoading || ariwa.isLoading;

  const cards: { tab: DropTab; card: (eager: boolean) => ReactNode }[] = list.map((drop, index) => {
    const info = infos.data?.[index]?.result as LaunchInfo | undefined;
    const state = info && dropState(info, now);
    return {
      tab: dropTab(dropListing(drop, state), state?.status),
      card: (eager) => <DropCard key={drop.id} drop={drop} info={info} state={state} now={now} failed={!info && !infos.isLoading} eager={eager} />,
    };
  });
  cards.push({ tab: ariwa.tab, card: (eager) => <AriwaCard key="ariwa" {...ariwa} eager={eager} /> });
  const tab = picked ?? (loading ? "open" : defaultDropTab(cards.map((entry) => entry.tab)));
  const shown = cards.filter((entry) => entry.tab === tab);

  return (
    <>
      <section className="section-shell pb-12 pt-10 sm:pt-14">
        <p className="eyebrow">Launchpad</p>
        <h1 className="display mt-4 text-[clamp(2.1rem,5vw,3.4rem)] text-ink">Mint new collections on GIWA.</h1>
        <div
          role="tablist"
          aria-label="Collection status"
          className="mt-9 inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full border border-ink/10 bg-paper/60 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`launchpad-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="launchpad-panel"
              onClick={() => setPicked(id)}
              className={cn(
                "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold transition",
                tab === id ? "bg-ink text-cream" : "text-ink-mute hover:text-ink",
              )}
            >
              {label}
              {!loading && <span className="tabular opacity-60">{cards.filter((entry) => entry.tab === id).length}</span>}
            </button>
          ))}
        </div>

        <div role="tabpanel" id="launchpad-panel" aria-labelledby={`launchpad-tab-${tab}`} className="mt-6">
          {loading ? (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((key) => <Skeleton key={key} className="aspect-[4/5] rounded-[26px]" />)}
            </div>
          ) : shown.length ? (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{shown.map((entry, index) => entry.card(index < FIRST_ROW))}</div>
          ) : (
            !drops.isError && <EmptyState title={TABS.find((entry) => entry.id === tab)!.empty} />
          )}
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

function DropCard({
  drop, info, state, now, failed, eager,
}: {
  drop: LaunchpadDrop;
  info: LaunchInfo | undefined;
  state: DropState | undefined;
  now: number;
  failed: boolean;
  eager: boolean;
}) {
  const listing = dropListing(drop, state);

  let line: string | undefined;
  if (info && state?.status === "upcoming") {
    line = `${PHASE_LABELS[state.phase.kind]} starts in ${countdown(state.phase.startsAt - now)}`;
  } else if (info && state?.status === "live" && listing === "open") {
    line = `${priceLabel(state.phase.price, info.paymentToken)} · ends in ${countdown(state.phase.endsAt - now)}`;
  }

  return (
    <Card
      href={`/launchpad/${drop.slug}`}
      name={drop.name}
      description={drop.description}
      image={resolveMediaUrl(drop.image_url)}
      status={dropStatus(state, failed, listing)}
      line={line}
      eager={eager}
    >
      {info && <MintProgress minted={info.totalMinted} supply={info.maxSupply} />}
    </Card>
  );
}

/** ARIWA's own drop runs on the earlier AriwaNFT contract, whose owner opens it on-chain. */
function useAriwaDrop() {
  const read = <T extends "totalMinted" | "maxSupply" | "publicMintOpen">(functionName: T) =>
    ({ address: LAUNCHPAD_NFT_ADDRESS, chainId: giwaSepolia.id, abi: AriwaNFTABI, functionName }) as const;
  const { data, isLoading } = useReadContracts({
    contracts: [read("totalMinted"), read("maxSupply"), read("publicMintOpen")],
    query: { enabled: Boolean(LAUNCHPAD_NFT_ADDRESS) },
  });
  const [minted, supply, open] = [data?.[0].result, data?.[1].result, data?.[2].result];
  const counts = minted !== undefined && supply !== undefined ? { totalMinted: minted, maxSupply: supply } : undefined;
  const soldOut = counts && counts.totalMinted >= counts.maxSupply;
  return { isLoading, counts, open, tab: dropTab(open ? "open" : "upcoming", soldOut ? "soldout" : undefined) };
}

function AriwaCard({ counts, open, tab, eager }: ReturnType<typeof useAriwaDrop> & { eager: boolean }) {
  let status: DropStatus = { label: "Unavailable", tone: "error", detail: "" };
  if (tab === "soldout") status = { label: "Sold out", tone: "soldout", detail: "" };
  else if (open) status = { label: "Live", tone: "live", detail: "" };
  else if (open === false) status = { label: "Closed", tone: "closed", detail: "" };

  return (
    <Card
      href="/launchpad/ariwa"
      name="ARIWA"
      description="ARIWA's first drop. 2,222 soft residents with on-chain supply."
      image="/art/nft/1.png"
      status={status}
      eager={eager}
    >
      {counts && <MintProgress minted={counts.totalMinted} supply={counts.maxSupply} />}
    </Card>
  );
}

function Card({
  href, name, description, image, status, line, eager, children,
}: {
  href: string;
  name: string;
  description: string;
  image: string | undefined;
  status: DropStatus;
  line?: string;
  eager: boolean;
  children?: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="ui-container group flex flex-col overflow-hidden rounded-[26px] transition duration-300 hover:-translate-y-1"
    >
      <NftImage resized eager={eager} sources={[image]} alt={`${name} artwork`} className="aspect-square w-full" />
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
