"use client";

import { Check } from "lucide-react";
import { countdown, priceLabel, type AllowlistEntry } from "@/lib/launchpad/hooks";
import { PHASE_LABELS, PUBLIC_PHASE, type DropPhase, type LaunchInfo } from "@/lib/launchpad/schedule";
import { cn } from "@/lib/utils/cn";
import { formatCount } from "./launchpad-format";

const time = (unix: number) =>
  new Date(unix * 1000).toLocaleString(undefined, { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

/** The phases as a timeline, with the connected wallet's place on each list. */
export function DropSchedule({
  phases, info, now, open, entries,
}: {
  phases: DropPhase[];
  info: LaunchInfo;
  now: number;
  /** False while the collection is Upcoming: no phase counts as running. */
  open: boolean;
  entries: (AllowlistEntry | undefined)[];
}) {
  return (
    <section>
      <h3 className="font-header text-[16px] font-extrabold tracking-[-0.02em] text-ink">Mint schedule</h3>
      <ol className="mt-4">
        {phases.map((phase, index) => {
          const ended = now >= phase.endsAt;
          const running = open && !ended && now >= phase.startsAt;
          const gated = phase.kind !== PUBLIC_PHASE;
          const entry = entries[index];
          return (
            <li key={phase.kind} className="relative flex gap-4 pb-6 last:pb-0">
              {index < phases.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-[9px] top-6 w-px bg-ink/15" />}
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border",
                  running ? "border-success bg-success/15" : "border-ink/15 bg-ink/[0.05]",
                )}
              >
                {running ? <span className="size-2 rounded-full bg-success" /> : ended && <Check className="size-3 text-ink-mute" />}
              </span>
              <div className={cn("min-w-0 flex-1", ended && "opacity-60")}>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-[13.5px] font-semibold text-ink">{PHASE_LABELS[phase.kind]}</p>
                  <span className="rounded-md bg-ink/[0.07] px-1.5 py-0.5 text-[10px] font-semibold text-ink-soft">
                    {gated ? "Allowlist" : "Everyone"}
                  </span>
                  {entry && gated && (
                    <span className={cn("text-[11px] font-semibold", entry.listed ? "text-success-ink" : "text-ink-mute")}>
                      {entry.listed ? "You are eligible" : "Not eligible"}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-[12px] leading-5 text-ink-soft">
                  {ended ? "Ended" : now < phase.startsAt ? `Starts: ${time(phase.startsAt)} (in ${countdown(phase.startsAt - now)})` : `Started: ${time(phase.startsAt)}`}
                  <br />
                  {ended ? time(phase.endsAt) : `Ends: ${time(phase.endsAt)}`}
                </p>
                <p className="mt-1 text-[12px] text-ink-mute">
                  <span className="font-semibold text-ink">{priceLabel(phase.price, info.paymentToken)}</span>
                  {" | "}
                  {phase.maxPerWallet ? `Limit ${formatCount(phase.maxPerWallet)} per wallet` : "No wallet limit"}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
