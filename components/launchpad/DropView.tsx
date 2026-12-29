"use client";

import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { useAccount } from "wagmi";
import Link from "@/components/ui/link";
import { EmptyState, NftImage, Skeleton } from "@/components/marketplace/ui";
import { giwaSepolia } from "@/lib/contracts/config";
import type { LaunchpadDrop } from "@/lib/launchpad/drops";
import { countdown, priceLabel, useAllowlist, useDrops, useLaunchInfo, useNow, type AllowlistEntry } from "@/lib/launchpad/hooks";
import { PHASE_LABELS, PUBLIC_PHASE, dropState, toDropPhases, type DropPhase, type LaunchInfo } from "@/lib/launchpad/schedule";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import { cn } from "@/lib/utils/cn";
import { DropStatusPill } from "./DropStatusPill";
import { DropLinks, MintProgress, dropStatus } from "./DropParts";
import { DropMintPanel } from "./DropMintPanel";
import { formatCount } from "./launchpad-format";

/** Keeps the counter moving, and picks up a schedule the owner changed. */
const LIVE_REFRESH_MS = 6_000;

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

function Drop({ drop }: { drop: LaunchpadDrop }) {
  const { address } = useAccount();
  const { data: info, isError, refetch } = useLaunchInfo(drop.contract_address, LIVE_REFRESH_MS);
  const now = useNow();
  const state = info && dropState(info, now);
  const phases = info ? toDropPhases(info) : [];
  const allowlist = useAllowlist(phases, address);
  const activeIndex = state && "phase" in state ? phases.findIndex((phase) => phase.kind === state.phase.kind) : -1;
  const banner = resolveMediaUrl(drop.banner_url);

  return (
    <section className="section-shell pb-20 pt-6">
      <Link href="/launchpad" className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-mute transition hover:text-iris">
        <ArrowLeft className="size-3.5" /> All launches
      </Link>

      {banner && <NftImage sources={[banner]} alt="" eager className="mt-4 aspect-[5/1] min-h-28 w-full rounded-[26px]" />}

      <div className="mt-4 grid items-start gap-5 lg:grid-cols-2">
        <NftImage
          sources={[resolveMediaUrl(drop.image_url)]}
          alt={`${drop.name} artwork`}
          eager
          className="aspect-square w-full rounded-[30px] border border-ink/[0.08] lg:sticky lg:top-[100px]"
        />

        <div className="space-y-4">
          <div className="ui-container rounded-[30px] p-5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-header text-[28px] font-extrabold leading-none tracking-[-0.045em] text-ink">{drop.name}</h1>
              <DropStatusPill status={dropStatus(state, isError, drop.status)} />
            </div>
            <p className="mt-3 whitespace-pre-line text-[12.5px] leading-6 text-ink-soft">{drop.description}</p>
            <div className="mt-4 flex flex-wrap gap-1.5">
              <DropLinks drop={drop} />
              <a
                href={`${giwaSepolia.blockExplorers.default.url}/address/${drop.contract_address}`}
                target="_blank"
                rel="noreferrer"
                aria-label="View contract on GIWA Explorer"
                title="View contract on GIWA Explorer"
                className="inline-flex size-9 items-center justify-center rounded-full border border-ink/10 bg-paper/60 text-ink-soft transition hover:border-iris/30 hover:bg-paper hover:text-iris"
              >
                <ArrowUpRight className="size-3.5" />
              </a>
            </div>
            {info && (
              <div className="mt-5">
                <MintProgress minted={info.totalMinted} supply={info.maxSupply} />
              </div>
            )}
          </div>

          {info && state ? (
            <>
              <DropMintPanel
                drop={drop}
                info={info}
                state={state}
                now={now}
                allowlist={activeIndex === -1 ? undefined : allowlist[activeIndex]}
              />
              <ol className="space-y-2.5" aria-label="Mint phases">
                {phases.map((phase, index) => (
                  <PhaseRow
                    key={phase.kind}
                    phase={phase}
                    info={info}
                    now={now}
                    current={drop.status !== "upcoming" && state.status === "live" && index === activeIndex}
                    entry={allowlist[index].data}
                  />
                ))}
              </ol>
              <p className="text-[10.5px] text-ink-mute">Times are in your time zone. Each phase starts the moment the one before it ends.</p>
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
    </section>
  );
}

const time = (unix: number) =>
  new Date(unix * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function PhaseRow({
  phase, info, now, current, entry,
}: {
  phase: DropPhase;
  info: LaunchInfo;
  now: number;
  current: boolean;
  entry?: AllowlistEntry;
}) {
  const ended = now >= phase.endsAt;
  return (
    <li
      className={cn(
        "rounded-2xl border px-4 py-3.5",
        current ? "border-iris/35 bg-iris/[0.05]" : "border-ink/[0.08] bg-paper/50",
        ended && "opacity-60",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] font-semibold text-ink">{PHASE_LABELS[phase.kind]}</p>
        <p className="tabular font-mono text-[10px] text-ink-mute">
          {ended
            ? "Ended"
            : now < phase.startsAt
              ? `Starts in ${countdown(phase.startsAt - now)}`
              : `Ends in ${countdown(phase.endsAt - now)}`}
        </p>
      </div>
      <p className="mt-1 text-[11.5px] text-ink-soft">
        {priceLabel(phase.price, info.paymentToken)} · {phase.maxPerWallet ? `${formatCount(phase.maxPerWallet)} per wallet` : "No wallet limit"}
      </p>
      <p className="mt-1 text-[11px] text-ink-mute">
        {time(phase.startsAt)} – {time(phase.endsAt)}
      </p>
      {phase.kind === PUBLIC_PHASE ? (
        <p className="mt-1.5 text-[11px] text-ink-mute">Open to everyone</p>
      ) : (
        entry && (
          <p className={cn("mt-1.5 text-[11px] font-semibold", entry.listed ? "text-success-ink" : "text-ink-mute")}>
            {entry.listed ? "Your wallet is on this list" : "Your wallet is not on this list"}
          </p>
        )
      )}
    </li>
  );
}
