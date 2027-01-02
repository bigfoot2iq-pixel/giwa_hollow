"use client";

import { Globe } from "lucide-react";
import { TelegramLogo } from "@/components/layout/TelegramLink";
import { XLogo } from "@/components/layout/XAccountLink";
import { DiscordIcon } from "@/components/marketplace/CollectionHeader";
import { safeLink } from "@/lib/marketplace/metadata";
import type { DropListing, LaunchpadDrop } from "@/lib/launchpad/drops";
import { PHASE_LABELS, type DropState } from "@/lib/launchpad/schedule";
import { formatCount, type DropStatus } from "./launchpad-format";

/** The pill for a collection: sold out first, then the admin's status, then the schedule. */
export function dropStatus(state: DropState | undefined, failed: boolean, listing: DropListing): DropStatus {
  if (listing === "upcoming" && state?.status !== "soldout") return { label: "Upcoming", tone: "setup", detail: "" };
  if (!state) return { label: failed ? "Unavailable" : "Syncing", tone: failed ? "error" : "loading", detail: "" };
  switch (state.status) {
    case "live":
      return { label: `${PHASE_LABELS[state.phase.kind]} live`, tone: "live", detail: "" };
    case "unscheduled":
      return { label: "Upcoming", tone: "setup", detail: "" };
    case "upcoming":
      return { label: "Starts soon", tone: "setup", detail: "" };
    case "soldout":
      return { label: "Sold out", tone: "soldout", detail: "" };
    case "ended":
      return { label: "Ended", tone: "closed", detail: "" };
  }
}

export function MintProgress({ minted, supply }: { minted: bigint; supply: bigint }) {
  const percent = supply > 0n ? Math.min(100, (Number(minted) / Number(supply)) * 100) : 0;
  return (
    <div>
      <div className="flex items-center justify-between font-mono text-[9.5px] text-ink-mute">
        <span>Items minted</span>
        <span className="tabular text-ink">
          <span className="mr-2 text-ink-mute">{Math.floor(percent)}%</span>
          {formatCount(minted)} / {formatCount(supply)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Collection mint progress"
        aria-valuemin={0}
        aria-valuemax={Number(supply)}
        aria-valuenow={Number(minted)}
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink/[0.07]"
      >
        <div
          className="h-full rounded-full bg-[linear-gradient(90deg,#8b77f2,#6c55e0_55%,#b96ab8)] transition-[width] duration-700 ease-out"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

export function DropLinks({ drop }: { drop: LaunchpadDrop }) {
  const links = [
    { label: "Website", href: safeLink(drop.website_url), icon: <Globe className="size-4" /> },
    { label: "X", href: safeLink(drop.x_url), icon: <XLogo className="size-3.5" /> },
    { label: "Discord", href: safeLink(drop.discord_url), icon: <DiscordIcon className="size-4" /> },
    { label: "Telegram", href: safeLink(drop.telegram_url), icon: <TelegramLogo className="size-4" /> },
  ].filter((link) => link.href);

  return links.map((link) => (
    <a
      key={link.label}
      href={link.href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${drop.name} on ${link.label}`}
      title={link.label}
      className="inline-flex size-9 items-center justify-center rounded-full border border-ink/10 bg-paper/85 text-ink-soft transition hover:border-iris/30 hover:bg-paper hover:text-iris"
    >
      {link.icon}
    </a>
  ));
}
