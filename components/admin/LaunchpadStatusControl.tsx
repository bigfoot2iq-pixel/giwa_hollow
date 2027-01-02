"use client";

import { useState } from "react";
import { toast } from "sonner";
import { dropStatus } from "@/components/launchpad/DropParts";
import { DropStatusPill } from "@/components/launchpad/DropStatusPill";
import { dropListing, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { useLaunchInfo, useNow } from "@/lib/launchpad/hooks";
import { dropState, type DropState } from "@/lib/launchpad/schedule";
import { useAdminDrops } from "./useLaunchpadAdmin";

/** The two manual statuses, and the one that follows the schedule. */
const CHOICES = {
  upcoming: { label: "Upcoming", patch: { status: "upcoming", auto_open: false }, done: "now Upcoming" },
  auto: { label: "Opens on schedule", patch: { status: "upcoming", auto_open: true }, done: "going to open when its schedule starts" },
  open: { label: "Open", patch: { status: "open", auto_open: false }, done: "now Open" },
} as const;
type Choice = keyof typeof CHOICES;

/** The status and the schedule are separate: say so when they disagree. */
function statusNote(drop: LaunchpadDrop, state: DropState | undefined): string | null {
  if (state?.status === "unscheduled") {
    return drop.auto_open ? "No mint schedule yet. This opens by itself once the contract owner adds one and it starts." : "Add a mint schedule before opening this.";
  }
  if (drop.auto_open || drop.status !== "upcoming") return null;
  if (state?.status === "live") return "The schedule has started. Set this to Open to show the mint button.";
  if (state?.status === "ended") return "The schedule has ended. Update the phases before opening this.";
  return null;
}

/** What visitors see, and the switch that decides it. */
export function DropStatusControl({ drop }: { drop: LaunchpadDrop }) {
  const { update } = useAdminDrops();
  const [saving, setSaving] = useState(false);
  const { data: info, isError } = useLaunchInfo(drop.contract_address);
  const now = useNow();

  if (!drop.contract_address) return <DropStatusPill status={{ label: "Draft", tone: "closed", detail: "" }} />;

  const state = info && dropState(info, now);
  const note = statusNote(drop, state);
  const status = drop.published ? dropStatus(state, isError, dropListing(drop, state)) : { label: "Hidden", tone: "closed" as const, detail: "" };

  async function change(choice: Choice) {
    setSaving(true);
    try {
      await update(drop.id, CHOICES[choice].patch);
      toast.success(`${drop.name} is ${CHOICES[choice].done}.`);
    } catch (changeError) {
      toast.error((changeError as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {/* The switch already says Upcoming, unless it follows the schedule. */}
        {(status.label !== "Upcoming" || drop.auto_open) && <DropStatusPill status={status} />}
        {state?.status !== "soldout" && (
          <select
            aria-label={`Status of ${drop.name}`}
            value={drop.auto_open ? "auto" : drop.status}
            disabled={saving}
            onChange={(event) => void change(event.target.value as Choice)}
            className="h-9 rounded-full border border-ink/10 bg-paper px-3 text-[11px] font-semibold text-ink disabled:opacity-50"
          >
            {(Object.keys(CHOICES) as Choice[]).map((choice) => (
              <option key={choice} value={choice} disabled={choice === "open" && state?.status === "unscheduled"}>
                {CHOICES[choice].label}
              </option>
            ))}
          </select>
        )}
      </div>
      {note && <p className="mt-1.5 max-w-64 text-[11px] leading-4 text-warning-ink">{note}</p>}
    </div>
  );
}
