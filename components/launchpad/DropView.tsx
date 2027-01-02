"use client";

import { useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useAccount } from "wagmi";
import type { Address, Hash } from "viem";
import Link from "@/components/ui/link";
import { EmptyState, Skeleton, Tabs } from "@/components/marketplace/ui";
import { dropListing, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { dropCollection, useAllowlist, useDropActivity, useDrops, useLaunchInfo, useNow } from "@/lib/launchpad/hooks";
import { dropState, toDropPhases } from "@/lib/launchpad/schedule";
import { useOwnedTokens } from "@/lib/marketplace/hooks/tokens";
import { DropActivity } from "./DropActivity";
import { DropHeader } from "./DropHeader";
import { DropHolders } from "./DropHolders";
import { MintProgress, dropStatus } from "./DropParts";
import { DropMintPanel } from "./DropMintPanel";
import { DropArtwork, DropNftGrid, MintReveal } from "./DropNfts";
import { DropSchedule } from "./DropSchedule";
import { DropStatusPill } from "./DropStatusPill";

/** /launchpad/<slug>. */
export function DropView({ slug }: { slug: string }) {
  const drops = useDrops();
  const drop = drops.data?.find((entry) => entry.slug === slug);

  if (drop) return <Drop drop={drop} />;
  return (
    <section className="section-shell py-12">
      {drops.isLoading ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <Skeleton className="aspect-square rounded-[30px]" />
          <Skeleton className="h-96 rounded-[30px]" />
        </div>
      ) : (
        <EmptyState
          title={drops.isError ? "This page could not be loaded" : "No collection here"}
          body={drops.isError ? "Check your connection and try again." : "This launch does not exist, or it is not public yet."}
          action={
            drops.isError ? (
              <button type="button" onClick={() => void drops.refetch()} className="btn-ink h-11 px-5 text-[11px]">Try again</button>
            ) : (
              <Link href="/launchpad" className="btn-ink h-11 px-5 text-[11px]">See all launches</Link>
            )
          }
        />
      )}
    </section>
  );
}

type DropTabId = "mint" | "items" | "activity" | "holders" | "mine";
const ITEMS_PAGE = 20;

/** Token ids count up from 1 in mint order: this is newest first. */
const latestIds = (minted: number, count: number): bigint[] =>
  Array.from({ length: Math.min(count, minted) }, (_, i) => BigInt(minted - i));

function Drop({ drop }: { drop: LaunchpadDrop }) {
  const { address } = useAccount();
  const { data: info, isError, refetch } = useLaunchInfo(drop.contract_address, true);
  const activity = useDropActivity(drop.contract_address, info);
  const now = useNow();
  const state = info && dropState(info, now);
  const phases = info ? toDropPhases(info) : [];
  const allowlist = useAllowlist(phases, address);
  const phase = state && "phase" in state ? state.phase : undefined;
  const status = dropStatus(state, isError, dropListing(drop, state));
  const activeIndex = phases.findIndex((entry) => entry.kind === phase?.kind);

  const [tab, setTab] = useState<DropTabId>("mint");
  const [itemCount, setItemCount] = useState(ITEMS_PAGE);
  const collection = useMemo(() => dropCollection(drop), [drop]);
  const [mints, setMints] = useState<{ wallet: Address; hash: Hash; tokenIds: bigint[] }[]>([]);
  const [reveal, setReveal] = useState<(typeof mints)[number] | null>(null);
  const holdings = useOwnedTokens(address, [collection]);
  // The explorer needs a moment to index a mint, so add this visit's own.
  const held = holdings.data;
  // Stable lists: the countdown re-renders this page every second, and the
  // memoized grids below should not follow it.
  const owned = useMemo(
    () =>
      [
        ...new Set([
          ...mints.filter((mint) => mint.wallet === address).flatMap((mint) => mint.tokenIds),
          ...(held ?? []).map((token) => token.tokenId),
        ]),
      ].sort((a, b) => (a < b ? 1 : -1)),
    [mints, held, address],
  );
  const minted = Number(info?.totalMinted ?? 0n);
  const newest = useMemo(() => latestIds(minted, 3), [minted]);
  const items = useMemo(() => latestIds(minted, itemCount), [minted, itemCount]);

  return (
    <section className="section-shell pb-20 pt-6">
      <Link href="/launchpad" className="mb-4 inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-mute transition hover:text-iris">
        <ArrowLeft className="size-3.5" /> All launches
      </Link>
      <DropHeader
        drop={drop}
        info={info}
        status={status}
        phase={phase ?? phases.at(-1)}
        owners={activity.data?.owners}
      />

      <Tabs
        className="mt-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "mint", label: "Mint" },
          { id: "items", label: "Items", count: info ? minted : undefined },
          { id: "activity", label: "Activity" },
          { id: "holders", label: "Holders", count: activity.data?.owners },
          { id: "mine", label: "Your items", count: address ? owned.length : undefined },
        ]}
      />

      {tab === "mint" && (
        <>
          <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-8">
            <DropArtwork drop={drop} collection={collection} latest={newest} />
            <div className="space-y-6">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h2 className="font-header text-[26px] font-extrabold tracking-[-0.04em] text-ink">Mint {drop.name}</h2>
                <DropStatusPill
                  status={status}
                  className={status.tone === "setup" ? "border-iris/25 bg-iris/[0.08] text-iris-deep" : undefined}
                />
              </div>
              {info && state ? (
                <>
                  <MintProgress minted={info.totalMinted} supply={info.maxSupply} />
                  <DropMintPanel
                    drop={drop}
                    info={info}
                    state={state}
                    now={now}
                    allowlist={activeIndex === -1 ? undefined : allowlist[activeIndex]}
                    onMinted={(mint) => {
                      setMints((current) => [...current, mint]);
                      setReveal(mint);
                    }}
                  />
                  {phases.length > 0 && (
                    <DropSchedule
                      phases={phases}
                      info={info}
                      now={now}
                      open={dropListing(drop, state) === "open" && state.status === "live"}
                      entries={allowlist.map((entry) => entry.data)}
                    />
                  )}
                </>
              ) : isError ? (
                <EmptyState
                  title="The contract could not be read"
                  body="GIWA did not answer. Your wallet is not affected."
                  action={<button type="button" onClick={() => void refetch()} className="btn-ink h-11 px-5 text-[11px]">Try again</button>}
                />
              ) : (
                <Skeleton className="h-64 rounded-[30px]" />
              )}
            </div>
          </div>
          <section className="mt-12 max-w-3xl">
            <h3 className="font-header text-[16px] font-extrabold tracking-[-0.02em] text-ink">About {drop.name}</h3>
            <p className="mt-3 whitespace-pre-line text-[13px] leading-7 text-ink-soft">{drop.description}</p>
          </section>
        </>
      )}

      {tab === "items" && (
        <div className="mt-6">
          {minted > 0 ? (
            <>
              <DropNftGrid collection={collection} tokenIds={items} />
              {itemCount < minted && (
                <button type="button" onClick={() => setItemCount(itemCount + ITEMS_PAGE)} className="btn-soft mx-auto mt-6 flex h-11 px-6 text-[11px]">
                  Show more
                </button>
              )}
            </>
          ) : (
            <EmptyState title="Nothing minted yet" body="NFTs appear here as soon as they are minted." />
          )}
        </div>
      )}

      {tab === "activity" && (
        <div className="mt-6">
          <DropActivity
            collection={collection}
            transfers={activity.data?.transfers}
            isError={activity.isError}
            viewer={address}
          />
        </div>
      )}

      {tab === "holders" && (
        <div className="mt-6">
          <DropHolders
            address={collection.address}
            holders={activity.data?.holders}
            owners={activity.data?.owners}
            minted={minted}
            isLoading={activity.isLoading}
            viewer={address}
          />
        </div>
      )}

      {tab === "mine" && (
        <div className="mt-6">
          {owned.length > 0 ? (
            <DropNftGrid collection={collection} tokenIds={owned} />
          ) : (
            <EmptyState
              title={address ? "You have none yet" : "Connect your wallet"}
              body={address ? `Mint a ${drop.name} NFT and it shows up here.` : `Your ${drop.name} NFTs show up here.`}
            />
          )}
        </div>
      )}

      {reveal && (
        <MintReveal collection={collection} tokenIds={reveal.tokenIds} hash={reveal.hash} onClose={() => setReveal(null)} />
      )}
    </section>
  );
}
