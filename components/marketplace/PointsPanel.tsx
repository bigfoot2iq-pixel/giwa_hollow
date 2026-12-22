"use client";

import Link from "@/components/ui/link";
import { useAccount } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { Loader2, Sparkles, Trophy, Wallet } from "lucide-react";
import { NewTag } from "@/components/ui/new-tag";
import { formatPoints } from "@/lib/marketplace/points";
import { useMarketplacePoints } from "@/lib/marketplace/hooks/points";

/**
 * Lean rewards banner on the marketplace home: one combined points balance per
 * wallet, plus a shortcut to the points leaderboard.
 */
export function MarketplacePointsPanel() {
  const { address } = useAccount();
  const { openConnectModal } = useConnectModal();
  const query = useMarketplacePoints(address);
  const data = query.data;
  const setupRequired = Boolean(data?.setupRequired);
  const total = data?.wallet?.total;
  const loading = Boolean(address) && query.isLoading;

  return (
    <section className="ui-container relative overflow-hidden rounded-[30px] p-6 sm:p-7">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-16 -top-20 size-56 rounded-full bg-iris/[0.12] blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 left-1/3 size-44 rounded-full bg-blush/25 blur-3xl"
      />

      <div className="relative flex flex-wrap items-center justify-between gap-6 sm:gap-8">
        <div className="flex min-w-0 max-w-lg items-start gap-4">
          <span className="hidden size-11 shrink-0 items-center justify-center rounded-2xl border border-iris/20 bg-iris/[0.08] text-iris sm:flex">
            <Sparkles className="size-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-header text-2xl font-extrabold tracking-[-0.03em] text-ink">
                Marketplace points
              </h2>
              <NewTag />
            </div>
            <p className="mt-2 text-[12.5px] leading-6 text-ink-soft">
              Earn points for buying, selling and trading on the marketplace — one
              simple balance for everything you do.
            </p>
          </div>
        </div>

        {setupRequired ? (
          <div className="rounded-2xl border border-warning/25 bg-warning/[0.06] px-4 py-3 text-[12px] leading-5 text-warning-ink">
            Points are not configured yet. Apply{" "}
            <code className="font-mono">{data?.migration ?? "the points migration"}</code> and
            set up rules in Admin → Marketplace.
          </div>
        ) : address ? (
          <div className="flex shrink-0 items-center gap-5">
            <div>
              <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                Your points
              </p>
              <p className="mt-1.5 font-header text-[clamp(1.9rem,3.5vw,2.5rem)] font-extrabold leading-none tracking-[-0.04em] text-ink tabular-nums">
                {loading ? (
                  <Loader2 className="size-6 animate-spin text-ink-mute" />
                ) : (
                  formatPoints(total ?? 0)
                )}
              </p>
            </div>
            <Link
              href="/leaderboard"
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-ink/10 bg-paper/70 px-4 text-[11.5px] font-semibold text-ink transition hover:border-iris/30 hover:text-iris-deep"
            >
              <Trophy className="size-3.5 text-iris" />
              Leaderboard
            </Link>
          </div>
        ) : (
          <div className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end">
            <button
              type="button"
              onClick={() => openConnectModal?.()}
              className="btn-iris h-11! px-5! text-[12px]!"
            >
              <Wallet className="size-4" />
              Connect wallet
            </button>
            <span className="text-[10.5px] text-ink-mute">to see your points</span>
          </div>
        )}
      </div>

      {query.isError && (
        <p className="relative mt-4 text-[11.5px] text-danger-ink">
          Could not load points right now.{" "}
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="font-semibold underline underline-offset-2"
          >
            Retry
          </button>
        </p>
      )}
    </section>
  );
}
