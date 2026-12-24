"use client";

import Link from "@/components/ui/link";
import { useAccount } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import {
  ArrowDownUp,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  Coins,
  HandCoins,
  Layers,
  Loader2,
  Send,
  ShoppingCart,
  Sparkles,
  Tag,
  Trophy,
  Wallet,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { NewTag } from "@/components/ui/new-tag";
import { cn } from "@/lib/utils/cn";
import { timeAgo } from "@/lib/marketplace/format";
import {
  MARKETPLACE_POINTS_MIGRATION,
  POINT_ACTIVITIES,
  POINT_ACTIVITY_META,
  POINT_SCOPES,
  POINT_SCOPE_META,
  describePointWindow,
  formatPoints,
  type PointActivity,
  type PointRule,
  type PointScope,
  type PointScopeConfig,
} from "@/lib/marketplace/points";
import {
  useMarketplacePoints,
  usePointsConfig,
} from "@/lib/marketplace/hooks/points";

const ACTIVITY_ICONS: Record<PointActivity, LucideIcon> = {
  sale: ShoppingCart,
  sell: Coins,
  token_buy: ArrowDownUp,
  token_sell: ArrowRightLeft,
  listing: Tag,
  offer: HandCoins,
  collection_offer: Layers,
  transfer: Send,
  mint: Sparkles,
};

const ACTIVITY_TONES: Record<PointActivity, string> = {
  sale: "bg-mint/45 text-mint-ink",
  sell: "bg-butter/50 text-butter-ink",
  token_buy: "bg-lilac/50 text-lilac-ink",
  token_sell: "bg-peach/55 text-peach-ink",
  listing: "bg-sky/45 text-sky-ink",
  offer: "bg-lilac/45 text-lilac-ink",
  collection_offer: "bg-blush/45 text-blush-ink",
  transfer: "bg-peach/45 text-peach-ink",
  mint: "bg-mint/45 text-mint-ink",
};

const ACTIVITY_ORDER = new Map(
  POINT_ACTIVITIES.map((activity, index) => [activity, index]),
);

function SkeletonLine({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("block animate-pulse rounded-full bg-ink/[0.08]", className)}
    />
  );
}

function activeRulesFor(rules: PointRule[] | undefined, scope: PointScope) {
  if (!rules) return [];
  return rules
    .filter(
      (rule) =>
        rule.scope === scope && rule.enabled !== false && rule.points > 0,
    )
    .sort(
      (a, b) =>
        (ACTIVITY_ORDER.get(a.activity) ?? 99) -
        (ACTIVITY_ORDER.get(b.activity) ?? 99),
    );
}

export default function PointsPage() {
  const configQuery = usePointsConfig();

  return (
    <div className="page-shell">
      <PointsHero />

      <PoolsSection
        scopes={configQuery.data?.scopes}
        rules={configQuery.data?.rules}
        setupRequired={Boolean(configQuery.data?.setupRequired)}
        loading={configQuery.isLoading}
      />

      <RulesSection
        scopes={configQuery.data?.scopes}
        rules={configQuery.data?.rules}
        setupRequired={Boolean(configQuery.data?.setupRequired)}
        migration={configQuery.data?.migration}
        loading={configQuery.isLoading}
        isError={configQuery.isError}
        onRetry={() => void configQuery.refetch()}
      />

      <HowItWorks />

      <ClosingCta />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Hero + wallet                                                              */
/* -------------------------------------------------------------------------- */

function PointsHero() {
  const { address } = useAccount();
  const { openConnectModal } = useConnectModal();
  const configQuery = usePointsConfig();
  const walletQuery = useMarketplacePoints(address);
  const setupRequired = Boolean(
    configQuery.data?.setupRequired || walletQuery.data?.setupRequired,
  );
  const migration =
    configQuery.data?.migration ??
    walletQuery.data?.migration ??
    MARKETPLACE_POINTS_MIGRATION;
  const wallet = walletQuery.data?.wallet;
  const events = walletQuery.data?.events ?? [];
  const loadingWallet = Boolean(address) && walletQuery.isLoading;

  return (
    <section className="grid gap-8 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)] lg:items-start lg:gap-10">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <p className="eyebrow">Rewards</p>
          <NewTag />
        </div>
        <h1 className="display mt-5 text-[clamp(2.5rem,5.6vw,4.3rem)] text-ink">
          Every move earns <span className="text-gradient">points.</span>
        </h1>
        <p className="mt-5 max-w-xl text-[14px] leading-7 text-ink-soft">
          Buying, selling, listing, making offers, transferring, minting and
          trading ARIWA all count. Points are tracked automatically from your
          on-chain activity — no sign-up, no claim transaction, one combined
          balance.
        </p>

        <div className="mt-7 flex flex-wrap gap-2.5">
          <Link href="/marketplace" className="btn-iris h-12! px-6!">
            Start earning
            <ArrowRight className="size-4" />
          </Link>
          <Link href="/trade" className="btn-soft h-12! px-5!">
            <ArrowDownUp className="size-4" />
            Trade ARIWA
          </Link>
          <Link href="/leaderboard" className="btn-soft h-12! px-5!">
            <Trophy className="size-4" />
            Leaderboard
          </Link>
        </div>

        <div className="mt-8 flex flex-wrap gap-2">
          {[
            { icon: Sparkles, label: "Automatic from chain activity" },
            { icon: Layers, label: "Two pools, one total" },
            { icon: Clock, label: "Rolling award intervals" },
          ].map(({ icon: Icon, label }) => (
            <span
              key={label}
              className="inline-flex items-center gap-1.5 rounded-full border border-ink/[0.08] bg-paper/60 px-3 py-1.5 text-[11px] font-medium text-ink-soft"
            >
              <Icon className="size-3.5 text-iris" />
              {label}
            </span>
          ))}
        </div>
      </div>

      <aside className="ui-container relative overflow-hidden rounded-[30px] p-6 sm:p-7">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 size-56 rounded-full bg-iris/[0.14] blur-3xl"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 left-1/4 size-44 rounded-full bg-blush/30 blur-3xl"
        />

        <div className="relative">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">
                Your wallet
              </p>
              <h2 className="mt-1 font-header text-xl font-extrabold tracking-[-0.03em] text-ink">
                Points balance
              </h2>
            </div>
            <span className="pill">
              <span className="live-dot" />
              live
            </span>
          </div>

          {setupRequired ? (
            <div className="mt-5 rounded-2xl border border-warning/25 bg-warning/[0.07] px-4 py-3.5 text-[12px] leading-5 text-warning-ink">
              Points are not configured yet. Apply{" "}
              <code className="font-mono">{migration}</code> and set the pools and
              activity rules in Admin → Marketplace → Marketplace points.
            </div>
          ) : !address ? (
            <div className="mt-5">
              <div className="flex items-center gap-3 rounded-2xl border border-iris/15 bg-iris/[0.05] px-4 py-4">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl border border-iris/20 bg-paper/80 text-iris">
                  <Wallet className="size-5" />
                </span>
                <p className="text-[12px] leading-5 text-ink-soft">
                  Connect your wallet to see your combined points, pool split and
                  recent awards.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openConnectModal?.()}
                className="btn-iris mt-4 h-11! w-full text-[12px]!"
              >
                <Wallet className="size-4" />
                Connect wallet
              </button>
            </div>
          ) : loadingWallet ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="size-6 animate-spin text-ink-mute" />
            </div>
          ) : walletQuery.isError ? (
            <div className="mt-5 rounded-2xl border border-danger/25 bg-danger/[0.06] px-4 py-3.5 text-[12px] leading-5 text-danger-ink">
              Could not load your points right now.{" "}
              <button
                type="button"
                onClick={() => void walletQuery.refetch()}
                className="font-semibold underline underline-offset-2"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="mt-5">
              <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-mute">
                Total points
              </p>
              <p className="mt-1.5 font-header text-[clamp(2.6rem,5vw,3.4rem)] font-extrabold leading-none tracking-[-0.05em] text-ink tabular-nums">
                {formatPoints(wallet?.total ?? 0)}
              </p>

              <div className="mt-5 grid grid-cols-2 gap-2.5">
                <div className="rounded-2xl border border-ink/[0.07] bg-paper/65 px-3.5 py-3">
                  <p className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-ink-mute">
                    ARIWA pool
                  </p>
                  <p className="mt-1 font-header text-lg font-extrabold tabular-nums text-ink">
                    {formatPoints(wallet?.ariwa ?? 0)}
                  </p>
                </div>
                <div className="rounded-2xl border border-ink/[0.07] bg-paper/65 px-3.5 py-3">
                  <p className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-ink-mute">
                    Other collections
                  </p>
                  <p className="mt-1 font-header text-lg font-extrabold tabular-nums text-ink">
                    {formatPoints(wallet?.other ?? 0)}
                  </p>
                </div>
              </div>

              {events.length > 0 && (
                <div className="mt-5">
                  <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-ink-mute">
                    Recent awards
                  </p>
                  <ul className="mt-2 divide-y divide-ink/[0.06] rounded-2xl border border-ink/[0.07] bg-paper/55 px-3.5">
                    {events.slice(0, 3).map((event) => (
                      <li
                        key={event.eventKey}
                        className="flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-[11.5px] font-semibold text-ink">
                            {POINT_ACTIVITY_META[event.activity]?.label ??
                              event.activity}
                          </p>
                          <p className="mt-0.5 truncate font-mono text-[8.5px] uppercase tracking-[0.1em] text-ink-mute">
                            {POINT_SCOPE_META[event.scope]?.shortLabel ??
                              event.scope}{" "}
                            · {event.eventTimestamp ? timeAgo(event.eventTimestamp) : "recently"}
                          </p>
                        </div>
                        <span className="shrink-0 font-header text-[13px] font-extrabold text-iris-deep tabular-nums">
                          +{formatPoints(event.points)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center gap-2">
                <Link
                  href="/leaderboard"
                  className="inline-flex h-10 items-center gap-1.5 rounded-full border border-ink/10 bg-paper/70 px-4 text-[11.5px] font-semibold text-ink transition hover:border-iris/30 hover:text-iris-deep"
                >
                  <Trophy className="size-3.5 text-iris" />
                  View leaderboard
                </Link>
                <Link
                  href="/profile"
                  className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-semibold text-ink-soft transition hover:text-iris-deep"
                >
                  Your profile
                  <ArrowRight className="size-3.5" />
                </Link>
              </div>
            </div>
          )}
        </div>
      </aside>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Pools                                                                      */
/* -------------------------------------------------------------------------- */

function PoolsSection({
  scopes,
  rules,
  setupRequired,
  loading,
}: {
  scopes?: PointScopeConfig[];
  rules?: PointRule[];
  setupRequired: boolean;
  loading: boolean;
}) {
  return (
    <section className="mt-14 sm:mt-16">
      <div className="max-w-2xl">
        <p className="eyebrow">Two pools</p>
        <h2 className="display mt-3 text-[clamp(1.9rem,3.6vw,2.7rem)] text-ink">
          One balance, two earning pools.
        </h2>
        <p className="mt-3 text-[12.5px] leading-6 text-ink-soft">
          Every activity belongs to one pool based on its collection. ARIWA
          collection activity and ARIWA token trades share the ARIWA pool; every
          other launched collection shares the marketplace pool. Both pools add
          up to the same total.
        </p>
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        {POINT_SCOPES.map((scope) => {
          const config = scopes?.find((entry) => entry.scope === scope);
          const activeRules = activeRulesFor(rules, scope);
          return (
            <PoolCard
              key={scope}
              scope={scope}
              config={config}
              activeRuleCount={activeRules.length}
              setupRequired={setupRequired}
              loading={loading && !config}
            />
          );
        })}
      </div>
    </section>
  );
}

function PoolCard({
  scope,
  config,
  activeRuleCount,
  setupRequired,
  loading,
}: {
  scope: PointScope;
  config?: PointScopeConfig;
  activeRuleCount: number;
  setupRequired: boolean;
  loading: boolean;
}) {
  const isAriwa = scope === "ariwa";
  return (
    <div className="ui-container relative overflow-hidden rounded-[28px] p-5 sm:p-6">
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -right-14 -top-16 size-44 rounded-full blur-3xl",
          isAriwa ? "bg-lilac/40" : "bg-sky/40",
        )}
      />
      <div className="relative flex items-start gap-4">
        <span
          className={cn(
            "flex size-12 shrink-0 items-center justify-center rounded-2xl border",
            isAriwa
              ? "border-iris/20 bg-lilac/45 text-lilac-ink"
              : "border-sky/60 bg-sky/40 text-sky-ink",
          )}
        >
          {isAriwa ? (
            <Sparkles className="size-5" />
          ) : (
            <Layers className="size-5" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-header text-xl font-extrabold tracking-[-0.03em] text-ink">
              {POINT_SCOPE_META[scope].label}
            </h3>
            {config ? (
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 font-mono text-[8px] uppercase tracking-[0.12em]",
                  config.enabled
                    ? "bg-success/12 text-success-ink"
                    : "bg-warning/15 text-warning-ink",
                )}
              >
                {config.enabled ? "Active" : "Paused"}
              </span>
            ) : null}
          </div>
          <p className="mt-1.5 text-[12px] leading-5 text-ink-soft">
            {POINT_SCOPE_META[scope].description}
          </p>
        </div>
      </div>

      <div className="relative mt-5 grid grid-cols-2 gap-2.5">
        <div className="rounded-2xl border border-ink/[0.07] bg-paper/65 px-3.5 py-3">
          <p className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-ink-mute">
            Award interval
          </p>
          {loading ? (
            <SkeletonLine className="mt-2 h-5 w-12" />
          ) : config ? (
            <>
              <p className="mt-1 font-header text-lg font-extrabold tabular-nums text-ink">
                {config.windowHours}h
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-ink-mute">
                rolling window
              </p>
            </>
          ) : (
            <p className="mt-1 font-header text-lg font-extrabold text-ink-faint">
              —
            </p>
          )}
        </div>
        <div className="rounded-2xl border border-ink/[0.07] bg-paper/65 px-3.5 py-3">
          <p className="font-mono text-[8.5px] uppercase tracking-[0.16em] text-ink-mute">
            Active rules
          </p>
          {loading ? (
            <SkeletonLine className="mt-2 h-5 w-8" />
          ) : setupRequired || !config ? (
            <p className="mt-1 font-header text-lg font-extrabold text-ink-faint">
              —
            </p>
          ) : (
            <>
              <p className="mt-1 font-header text-lg font-extrabold tabular-nums text-ink">
                {activeRuleCount}
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-ink-mute">
                {activeRuleCount === 1 ? "activity rule" : "activity rules"}
              </p>
            </>
          )}
        </div>
      </div>

      {config ? (
        <p className="relative mt-3.5 flex items-start gap-2 text-[11px] leading-5 text-ink-mute">
          <Clock className="mt-0.5 size-3.5 shrink-0 text-iris" />
          <span>
            {describePointWindow(config)}.{" "}
            {isAriwa
              ? "Includes the ARIWA collection and ARIWA token swaps."
              : "Covers every other launched collection, pooled together."}
          </span>
        </p>
      ) : null}

      {config && !config.enabled && (
        <p className="relative mt-3 rounded-2xl border border-warning/25 bg-warning/[0.07] px-3.5 py-2.5 text-[11px] leading-5 text-warning-ink">
          This pool is paused — activity in it will not earn points until it is
          re-enabled.
        </p>
      )}
      {setupRequired && (
        <p className="relative mt-3 text-[11px] leading-5 text-ink-mute">
          Pool settings will appear once the points migration is applied.
        </p>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Rules                                                                      */
/* -------------------------------------------------------------------------- */

function RulesSection({
  scopes,
  rules,
  setupRequired,
  migration,
  loading,
  isError,
  onRetry,
}: {
  scopes?: PointScopeConfig[];
  rules?: PointRule[];
  setupRequired: boolean;
  migration?: string;
  loading: boolean;
  isError: boolean;
  onRetry: () => void;
}) {
  return (
    <section className="mt-14 sm:mt-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <p className="eyebrow">Ways to earn</p>
          <h2 className="display mt-3 text-[clamp(1.9rem,3.6vw,2.7rem)] text-ink">
            Live reward rules.
          </h2>
          <p className="mt-3 text-[12.5px] leading-6 text-ink-soft">
            These are the points currently on offer. Values and pool intervals
            are managed live and can change — whatever is shown here is what gets
            credited to your wallet.
          </p>
        </div>
        <Link
          href="/marketplace"
          className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-iris-deep transition hover:text-iris"
        >
          Explore the marketplace
          <ArrowRight className="size-3.5" />
        </Link>
      </div>

      {setupRequired ? (
        <div className="ui-container mt-6 rounded-[28px] p-6 sm:p-7">
          <div className="flex items-start gap-3 rounded-2xl border border-warning/25 bg-warning/[0.07] px-4 py-3.5 text-[12px] leading-5 text-warning-ink">
            <Clock className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-semibold">Points are not set up yet.</p>
              <p className="mt-1">
                Apply{" "}
                <code className="font-mono">
                  {migration ?? MARKETPLACE_POINTS_MIGRATION}
                </code>{" "}
                with <code className="font-mono">npm run db:migrate</code>, then configure pool intervals and activity rules in
                Admin → Marketplace → Marketplace points.
              </p>
            </div>
          </div>
        </div>
      ) : loading ? (
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          {POINT_SCOPES.map((scope) => (
            <div
              key={scope}
              className="ui-container rounded-[28px] p-6"
              aria-hidden="true"
            >
              <SkeletonLine className="h-5 w-40" />
              <SkeletonLine className="mt-3 h-3 w-56" />
              <div className="mt-6 space-y-4">
                {Array.from({ length: 3 }).map((_, index) => (
                  <div key={index} className="flex items-center gap-3">
                    <SkeletonLine className="size-9 shrink-0 rounded-xl" />
                    <div className="flex-1 space-y-2">
                      <SkeletonLine className="h-3 w-32" />
                      <SkeletonLine className="h-2.5 w-48" />
                    </div>
                    <SkeletonLine className="h-5 w-12" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="ui-container mt-6 flex flex-wrap items-center justify-between gap-3 rounded-[28px] p-6 text-[12px] text-ink-soft">
          <span>The live rules could not be loaded.</span>
          <button
            type="button"
            onClick={onRetry}
            className="btn-soft h-10! px-4! text-[12px]!"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          {POINT_SCOPES.map((scope) => {
            const config = scopes?.find((entry) => entry.scope === scope);
            const scopeRules = activeRulesFor(rules, scope);
            return (
              <div
                key={scope}
                className="ui-container overflow-hidden rounded-[28px]"
              >
                <div
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.07] px-5 py-4 sm:px-6",
                    scope === "ariwa"
                      ? "bg-lilac/25"
                      : "bg-sky/25",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-xl",
                        scope === "ariwa"
                          ? "bg-lilac/60 text-lilac-ink"
                          : "bg-sky/55 text-sky-ink",
                      )}
                    >
                      {scope === "ariwa" ? (
                        <Sparkles className="size-4" />
                      ) : (
                        <Layers className="size-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <h3 className="truncate font-header text-base font-extrabold tracking-[-0.02em] text-ink">
                        {POINT_SCOPE_META[scope].label}
                      </h3>
                      <p className="mt-0.5 font-mono text-[8.5px] uppercase tracking-[0.12em] text-ink-mute">
                        {config
                          ? describePointWindow(config)
                          : "Interval not available"}
                      </p>
                    </div>
                  </div>
                  <span className="pill shrink-0">
                    {scopeRules.length}{" "}
                    {scopeRules.length === 1 ? "rule" : "rules"}
                  </span>
                </div>

                <div className="px-5 py-4 sm:px-6">
                  {config && !config.enabled && (
                    <p className="mb-4 rounded-2xl border border-warning/25 bg-warning/[0.07] px-3.5 py-2.5 text-[11px] leading-5 text-warning-ink">
                      This pool is paused. Rules are shown for reference and will
                      not award points until it is re-enabled.
                    </p>
                  )}
                  {scopeRules.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-ink/15 px-4 py-8 text-center">
                      <p className="text-[12px] font-semibold text-ink">
                        No active rules in this pool yet
                      </p>
                      <p className="mt-1 text-[11px] leading-5 text-ink-mute">
                        Activity in {POINT_SCOPE_META[scope].shortLabel} will earn
                        points as soon as a rule is switched on.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-ink/[0.06]">
                      {scopeRules.map((rule) => {
                        const meta = POINT_ACTIVITY_META[rule.activity];
                        const Icon =
                          ACTIVITY_ICONS[rule.activity] ?? Sparkles;
                        return (
                          <li
                            key={rule.id}
                            className="flex items-start gap-3 py-3.5 first:pt-0.5 last:pb-0.5"
                          >
                            <span
                              className={cn(
                                "flex size-9 shrink-0 items-center justify-center rounded-xl",
                                ACTIVITY_TONES[rule.activity] ??
                                  "bg-lilac/45 text-lilac-ink",
                              )}
                            >
                              <Icon className="size-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <p className="text-[12.5px] font-semibold text-ink">
                                  {meta?.label ?? rule.activity}
                                </p>
                                {meta && (
                                  <span className="font-mono text-[8.5px] uppercase tracking-[0.1em] text-ink-mute">
                                    to {meta.creditedTo.toLowerCase()}
                                  </span>
                                )}
                              </div>
                              {meta && (
                                <p className="mt-0.5 text-[11px] leading-5 text-ink-soft">
                                  {meta.description}
                                </p>
                              )}
                            </div>
                            <div className="shrink-0 text-right">
                              <p className="text-gradient-rh font-header text-lg font-extrabold leading-none tracking-[-0.03em] tabular-nums">
                                +{formatPoints(rule.points)}
                              </p>
                              <p className="mt-1 font-mono text-[8px] uppercase tracking-[0.14em] text-ink-mute">
                                pts
                              </p>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* How it works                                                               */
/* -------------------------------------------------------------------------- */

function HowItWorks() {
  const steps = [
    {
      title: "Do it on-chain",
      body: "Buy, sell, list, make an offer, transfer or mint on the marketplace, or buy and sell ARIWA on the trade desk. Activity must land inside the pool's rolling interval to qualify.",
      icon: Sparkles,
    },
    {
      title: "We match the live rule",
      body: "The points engine reads GIWA chain activity and matches each event to the active rule for its collection's pool — ARIWA or other collections.",
      icon: CheckCircle2,
    },
    {
      title: "Credited once per interval",
      body: "Within a pool's interval, a wallet earns each activity rule once. Extra activity for the same rule waits for the next interval, and activity older than the interval is ignored.",
      icon: Clock,
    },
    {
      title: "Watch your total grow",
      body: "ARIWA-pool points and other-collection points combine into one balance on your profile, the marketplace banner and the points leaderboard.",
      icon: Trophy,
    },
  ];

  return (
    <section className="mt-14 grid gap-6 sm:mt-16 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-10">
      <div>
        <p className="eyebrow">How it works</p>
        <h2 className="display mt-3 text-[clamp(1.9rem,3.6vw,2.7rem)] text-ink">
          Earned automatically, credited to your wallet.
        </h2>
        <ol className="mt-6 space-y-4">
          {steps.map((step, index) => {
            const Icon = step.icon;
            return (
              <li
                key={step.title}
                className="flex items-start gap-4 rounded-[22px] border border-ink/[0.07] bg-paper/45 px-4 py-4"
              >
                <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-ink font-mono text-[11px] font-semibold text-cream">
                  {index + 1}
                  <span className="absolute -bottom-1 -right-1 flex size-4 items-center justify-center rounded-full border border-paper bg-iris text-white">
                    <Icon className="size-2.5" />
                  </span>
                </span>
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold text-ink">
                    {step.title}
                  </h3>
                  <p className="mt-1 text-[11.5px] leading-5 text-ink-soft">
                    {step.body}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      <div className="ui-container relative overflow-hidden rounded-[30px] p-6 sm:p-7">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -bottom-20 size-52 rounded-full bg-blush/25 blur-3xl"
        />
        <div className="relative">
          <span className="inline-flex size-11 items-center justify-center rounded-2xl border border-iris/20 bg-iris/[0.08] text-iris">
            <Sparkles className="size-5" />
          </span>
          <h3 className="mt-4 font-header text-2xl font-extrabold tracking-[-0.03em] text-ink">
            Good to know
          </h3>
          <ul className="mt-4 space-y-3.5">
            {[
              "Points are an off-chain wallet ledger, not an on-chain token — there is no claim step and no gas to collect them.",
              "A sale credits the buyer with the Buy rule and the seller with the Sell rule. The sale's settlement transfer is not counted as a separate transfer.",
              "Offers and listings earn their points after staying open for 1 hour, or as soon as they are accepted or sold. Cancel sooner and they earn nothing. An offer must be at least 10% of the floor price.",
              "Buying and selling the ARIWA token on the trade desk counts in the ARIWA pool only, alongside ARIWA collection activity.",
              "New awards refresh automatically after activity is indexed; give it a moment after your transaction confirms, then check your balance here.",
            ].map((line) => (
              <li
                key={line}
                className="flex items-start gap-2.5 text-[11.5px] leading-5 text-ink-soft"
              >
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-iris" />
                {line}
              </li>
            ))}
          </ul>
          <p className="mt-5 rounded-2xl border border-ink/[0.07] bg-paper/60 px-3.5 py-3 text-[10.5px] leading-5 text-ink-mute">
            Pool intervals and point values can be adjusted by the ARIWA team.
            The live rules above always reflect the current setup.
          </p>
        </div>
      </div>
    </section>
  );
}

function ClosingCta() {
  return (
    <section className="pastel-panel relative mt-14 overflow-hidden rounded-[30px] border border-ink/10 p-7 sm:mt-16 sm:p-9">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -right-10 -top-14 size-52 rounded-full bg-iris/20 blur-3xl"
      />
      <div className="relative flex flex-wrap items-end justify-between gap-6">
        <div className="max-w-lg">
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="eyebrow">Start earning</p>
            <NewTag />
          </div>
          <h2 className="display mt-4 text-[clamp(1.8rem,3.2vw,2.5rem)] text-ink">
            Put your next trade to work.
          </h2>
          <p className="mt-3 text-[12.5px] leading-6 text-ink-soft">
            Browse collections, make an offer or swap ARIWA — then watch your
            points climb toward the top of the leaderboard.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <Link href="/marketplace" className="btn-iris h-12! px-6!">
            Explore marketplace
            <ArrowRight className="size-4" />
          </Link>
          <Link href="/leaderboard" className="btn-ink h-12! px-5!">
            <Trophy className="size-4" />
            Leaderboard
          </Link>
        </div>
      </div>
    </section>
  );
}
