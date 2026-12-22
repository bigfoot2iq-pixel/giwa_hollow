"use client";

import Link from "@/components/ui/link";
import { ArrowRight, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { NewTag } from "@/components/ui/new-tag";
import {
  POINT_ACTIVITY_META,
  POINT_SCOPE_META,
  formatPoints,
  type PointActivity,
  type PointScope,
} from "@/lib/marketplace/points";
import {
  pointScopeForCollection,
  usePointReward,
} from "@/lib/marketplace/hooks/points";

type CollectionLike = { address: string; slug: string };
type Variant = "pill" | "mini" | "line" | "block";

const MOTIVATION: Record<PointActivity, string> = {
  sale: "Reward every pickup",
  sell: "Reward every sale",
  token_buy: "Reward every ARIWA buy",
  token_sell: "Reward every ARIWA sell",
  listing: "Reward every listing",
  offer: "Reward every offer",
  collection_offer: "Reward every collection bid",
  transfer: "Reward every transfer",
  mint: "Reward every mint",
};

interface PointsRewardProps {
  activity: PointActivity;
  variant?: Variant;
  /** Compact pills can omit the New tag in very dense rows. */
  showNew?: boolean;
  /** Label the pool when both pools can award the same activity. */
  showScope?: boolean;
  className?: string;
}

type ScopeProps =
  | { scope: PointScope; collection?: never }
  | { collection: CollectionLike; scope?: never };

/**
 * Live points hint for one marketplace or token activity. Reads the admin
 * configured rules once (shared query cache) and disappears cleanly while
 * loading, when the rule is paused, or when points are not set up yet.
 */
export function PointsReward({
  activity,
  variant = "pill",
  showNew = true,
  showScope = false,
  className,
  ...scopeProps
}: PointsRewardProps & ScopeProps) {
  const resolvedScope =
    scopeProps.scope ?? pointScopeForCollection(scopeProps.collection);
  const { points, scopeConfig } = usePointReward(resolvedScope, activity);
  if (points === null || points <= 0) return null;

  const meta = POINT_ACTIVITY_META[activity];
  const scopeLabel = POINT_SCOPE_META[resolvedScope].shortLabel;
  const hours = scopeConfig?.windowHours;
  const title = `${meta.label}: earn +${formatPoints(points)} points${
    showScope ? ` in ${POINT_SCOPE_META[resolvedScope].label}` : ""
  }${hours ? ` · one award every ${hours}h` : ""}`;

  if (variant === "block") {
    return (
      <div
        className={cn(
          "relative overflow-hidden rounded-2xl border border-iris/20 bg-[linear-gradient(120deg,rgba(139,119,242,0.10),rgba(246,199,216,0.16)_55%,rgba(191,221,244,0.14))] px-3.5 py-3",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-8 -top-10 size-24 rounded-full bg-iris/15 blur-2xl"
        />
        <div className="relative flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-iris/20 bg-paper/85 text-iris shadow-[inset_0_1px_0_rgba(255,255,255,0.7)]">
            <Sparkles className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-[12px] font-semibold text-ink">
                {MOTIVATION[activity]}{" "}
                <span className="text-gradient-rh font-header text-[15px] font-extrabold tracking-[-0.02em]">
                  +{formatPoints(points)} pts
                </span>
              </p>
              {showNew && <NewTag />}
              {showScope && (
                <span className="rounded-full bg-ink/[0.06] px-2 py-0.5 font-mono text-[8px] uppercase tracking-[0.1em] text-ink-soft">
                  {scopeLabel}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-5 text-ink-soft">
              {meta.description}{" "}
              <span className="text-ink-mute">
                Credited to the {meta.creditedTo.toLowerCase()} ·{" "}
                {POINT_SCOPE_META[resolvedScope].label}
                {hours ? ` · one award every ${hours}h` : ""}.
              </span>
            </p>
            <Link
              href="/points"
              className="mt-1.5 inline-flex items-center gap-1 text-[10.5px] font-semibold text-iris-deep transition hover:text-iris"
            >
              How points work
              <ArrowRight className="size-3" />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (variant === "mini") {
    return (
      <Link
        href="/points"
        title={title}
        className={cn(
          "inline-flex w-fit items-center gap-1 rounded-full border border-iris/20 bg-iris/[0.06] px-2 py-[3px] font-mono text-[8.5px] font-semibold uppercase tracking-[0.06em] text-iris-deep transition hover:border-iris/45 hover:bg-iris/[0.12]",
          className,
        )}
      >
        <Sparkles className="size-2.5 shrink-0 text-iris" />
        <span className="whitespace-nowrap">
          +{formatPoints(points)} pts{showScope ? ` · ${scopeLabel}` : ""}
        </span>
        {showNew && (
          <NewTag className="px-1.5 py-[2px] text-[7px] tracking-[0.1em]" />
        )}
      </Link>
    );
  }

  if (variant === "line") {
    return (
      <Link
        href="/points"
        title={title}
        className={cn(
          "inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-semibold text-iris-deep transition hover:text-iris",
          className,
        )}
      >
        <Sparkles className="size-3 shrink-0 text-iris" />
        <span>
          +{formatPoints(points)} pts{showScope ? ` · ${scopeLabel}` : ""}
        </span>
        {showNew && (
          <NewTag className="px-1.5 py-[2px] text-[7px] tracking-[0.1em]" />
        )}
      </Link>
    );
  }

  return (
    <Link
      href="/points"
      title={title}
      className={cn(
        "group inline-flex items-center gap-1.5 rounded-full border border-iris/25 bg-[linear-gradient(115deg,rgba(139,119,242,0.12),rgba(196,106,192,0.10))] px-2.5 py-1 text-[10.5px] font-semibold leading-none text-iris-deep shadow-[0_10px_24px_-18px_rgba(108,85,224,0.9)] transition hover:border-iris/45 hover:bg-iris/[0.12]",
        className,
      )}
    >
      <Sparkles className="size-3 shrink-0 text-iris transition duration-300 group-hover:rotate-12" />
      <span>
        Earn +{formatPoints(points)} pts
        {showScope ? ` · ${scopeLabel}` : ""}
      </span>
      {showNew && (
        <NewTag className="px-1.5 py-[2px] text-[7.5px] tracking-[0.1em]" />
      )}
    </Link>
  );
}

/**
 * Points hints for an action that can involve items from more than one
 * collection (bulk listing, cart checkout). Shows the matching rule for each
 * pool represented in the selection.
 */
export function PointsRewardForItems({
  items,
  activity,
  variant = "block",
  className,
}: {
  items: Array<{ collection: CollectionLike }>;
  activity: PointActivity;
  variant?: Variant;
  className?: string;
}) {
  const scopes = new Set<PointScope>();
  for (const item of items) {
    scopes.add(pointScopeForCollection(item.collection));
  }
  if (scopes.size === 0) return null;
  const ordered = (["ariwa", "other"] as const).filter((scope) =>
    scopes.has(scope),
  );
  const multi = ordered.length > 1;

  return (
    <div
      className={cn(
        "gap-2 empty:hidden",
        variant === "block" ? "flex flex-col" : "flex flex-wrap items-center",
        className,
      )}
    >
      {ordered.map((scope) => (
        <PointsReward
          key={scope}
          scope={scope}
          activity={activity}
          variant={variant}
          showScope={multi}
        />
      ))}
    </div>
  );
}
