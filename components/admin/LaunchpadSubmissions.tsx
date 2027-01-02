"use client";

import { useState } from "react";
import { format } from "date-fns";
import { Loader2, RefreshCw } from "lucide-react";
import { isAddress } from "viem";
import { toast } from "sonner";
import Link from "@/components/ui/link";
import { CopyButton, FormError, Skeleton } from "@/components/marketplace/ui";
import { cn } from "@/lib/utils/cn";
import { marketErrorMessage } from "@/lib/marketplace/errors";
import { shortAddress } from "@/lib/marketplace/format";
import type { SubmissionStatus, SubmissionSummary } from "@/lib/launchpad/submissions";
import { TextField } from "./LaunchpadCollectionFields";
import { useAdminSubmissions } from "./useLaunchpadAdmin";

const STATUS: Record<SubmissionStatus, { label: string; className: string }> = {
  submitted: { label: "To review", className: "bg-iris/10 text-iris-deep" },
  changes: { label: "Sent back", className: "bg-warning/[0.12] text-warning-ink" },
  invited: { label: "Not filled in yet", className: "bg-ink/[0.07] text-ink-soft" },
  launched: { label: "Launched", className: "bg-success/15 text-success-ink" },
};
/** What needs the admin comes first. */
const ORDER = Object.keys(STATUS) as SubmissionStatus[];

const when = (iso: string) => format(new Date(iso), "MMM d, p");

/** Give wallets access, and review what their owners submit. */
export function LaunchpadSubmissions() {
  const { data, error, isFetching, refresh, grant, remove } = useAdminSubmissions();
  const [wallet, setWallet] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const rows = [...(data ?? [])].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));

  async function run(key: string, action: () => Promise<void>, done: string) {
    setBusy(key);
    try {
      await action();
      toast.success(done);
    } catch (actionError) {
      toast.error(marketErrorMessage(actionError));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="ui-container rounded-[26px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.08] px-6 py-4">
        <div>
          <h3 className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Creator submissions</h3>
          <p className="mt-1 flex items-center gap-1.5 text-[11.5px] text-ink-mute">
            Creators with access sign in at <span className="font-mono text-ink-soft">/create/collection</span>
            <CopyButton
              value={typeof window === "undefined" ? "" : `${window.location.origin}/create/collection`}
              label="Copy the sign-in link"
            />
          </p>
        </div>
        <button type="button" disabled={isFetching} onClick={() => void refresh()} className="btn-soft h-10 px-4 text-[11px]">
          <RefreshCw className={cn("size-3.5", isFetching && "animate-spin")} /> Refresh
        </button>
      </div>

      <form
        className="flex flex-wrap items-end gap-2 border-b border-ink/[0.08] px-6 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            "grant",
            async () => {
              await grant(wallet.trim());
              setWallet("");
            },
            "Access given. Send the creator the sign-in link.",
          );
        }}
      >
        <TextField label="Creator wallet" className="min-w-64 flex-1" placeholder="0x…" value={wallet} onChange={setWallet} />
        <button
          type="submit"
          disabled={busy !== null || !isAddress(wallet.trim(), { strict: false })}
          className="btn-ink h-12 px-5 text-[11px]"
        >
          {busy === "grant" && <Loader2 className="size-3.5 animate-spin" />} Give access
        </button>
      </form>

      {error && !isFetching && <div className="p-6"><FormError message={marketErrorMessage(error)} /></div>}
      {!data && isFetching && <Skeleton className="m-6 h-16" />}
      {data?.length === 0 && <p className="px-6 py-8 text-[12px] text-ink-soft">No creator has access yet.</p>}

      <ul className="divide-y divide-ink/[0.08]">
        {rows.map((row) => (
          <Row
            key={row.id}
            row={row}
            busy={busy !== null}
            onRemove={() => void run(row.id, () => remove(row.id), "Access removed.")}
          />
        ))}
      </ul>
    </div>
  );
}

function Row({ row, busy, onRemove }: { row: SubmissionSummary; busy: boolean; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const status = STATUS[row.status];
  const notes = [
    row.submitted_at && `Submitted ${when(row.submitted_at)}`,
    row.submitted_at && (row.live_at ? `Goes live ${when(row.live_at)}` : "No live time"),
  ].filter(Boolean);

  return (
    <li className="flex flex-wrap items-center gap-3 px-6 py-4">
      <div className="min-w-48 flex-1">
        <p className="truncate text-[13px] font-semibold text-ink">{row.name ?? "New collection"}</p>
        <p className="flex items-center gap-1 font-mono text-[10.5px] text-ink-mute">
          {shortAddress(row.wallet)} <CopyButton value={row.wallet} label="Copy wallet" />
        </p>
        {notes.length > 0 && <p className="mt-0.5 text-[11px] text-ink-soft">{notes.join(" · ")}</p>}
      </div>
      <span className={cn("rounded-full px-2.5 py-1 text-[10.5px] font-semibold", status.className)}>{status.label}</span>
      {row.status === "submitted" && (
        <Link href={`/admin/launchpad/submissions/${row.id}`} className="btn-ink h-9 px-3.5 text-[11px]">Review</Link>
      )}
      {row.status === "launched" && row.collection_id && (
        <Link href={`/admin/launchpad/${row.collection_id}`} className="btn-soft h-9 px-3.5 text-[11px]">Manage</Link>
      )}
      {row.status !== "launched" && !row.collection_id && (
        <button
          type="button"
          disabled={busy}
          onClick={() => (confirming ? onRemove() : setConfirming(true))}
          onBlur={() => setConfirming(false)}
          className="h-9 px-2 text-[11px] font-semibold text-danger-ink hover:underline disabled:opacity-50"
        >
          {confirming ? "Remove for good?" : "Remove"}
        </button>
      )}
    </li>
  );
}
