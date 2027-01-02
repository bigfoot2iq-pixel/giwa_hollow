"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CopyButton, EmptyState, FormError, Skeleton } from "@/components/marketplace/ui";
import Link from "@/components/ui/link";
import { useNow } from "@/lib/launchpad/hooks";
import { REVIEW_HOURS, type Submission } from "@/lib/launchpad/submissions";
import { marketErrorMessage } from "@/lib/marketplace/errors";
import { CreateCollection } from "./LaunchpadCollectionCreate";
import { TextField } from "./LaunchpadCollectionFields";
import { useAdminDrops, useAdminSubmission, useAdminSubmissions } from "./useLaunchpadAdmin";

/** The creator's form, already filled in: check it, then deploy or send it back. */
export function ReviewSubmission({ id }: { id: string }) {
  const router = useRouter();
  const submission = useAdminSubmission(id);
  const submissions = useAdminSubmissions();
  const drops = useAdminDrops();
  const data = submission.data;

  if (submission.error && !submission.isFetching) {
    return (
      <EmptyState
        title="The submission could not be loaded"
        body={marketErrorMessage(submission.error)}
        action={<button type="button" onClick={() => void submission.refetch()} className="btn-ink h-11 px-5 text-[11px]">Try again</button>}
      />
    );
  }
  // The draft, if there is one, has to be known before the form is filled in.
  if (!data || (data.collection_id && drops.isLoading)) return <Skeleton className="h-96 rounded-[26px]" />;
  if (data.status !== "submitted" || !data.form) {
    return (
      <EmptyState
        title={data.status === "launched" ? "Already launched" : "Waiting for the creator"}
        body={data.status === "launched" ? undefined : "There is nothing to review until they submit the form."}
        action={
          data.collection_id ? (
            <Link href={`/admin/launchpad/${data.collection_id}`} className="btn-ink h-11 px-5 text-[11px]">Manage collection</Link>
          ) : undefined
        }
      />
    );
  }

  const draft = drops.data?.find((drop) => drop.id === data.collection_id);
  return (
    <div className="space-y-6">
      <ReviewHeader submission={data} canSendBack={!data.collection_id} />
      <CreateCollection
        drop={draft}
        submission={data}
        onDeployed={(drop) => {
          void submissions.refresh();
          router.replace(`/admin/launchpad/${drop.id}`);
        }}
      />
    </div>
  );
}

const when = (time: number) => format(new Date(time), "EEE, MMM d 'at' p");

function ReviewHeader({ submission, canSendBack }: { submission: Submission; canSendBack: boolean }) {
  const router = useRouter();
  const { sendBack } = useAdminSubmissions();
  const now = useNow() * 1000;
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = submission.live_at ? Date.parse(submission.live_at) : null;
  const due = Date.parse(submission.submitted_at!) + REVIEW_HOURS * 3_600_000;

  async function send() {
    setError(null);
    setSaving(true);
    try {
      await sendBack(submission.id, note);
      toast.success("Sent back. The creator sees your note when they sign in.");
      router.push("/admin");
    } catch (sendError) {
      setError(marketErrorMessage(sendError));
      setSaving(false);
    }
  }

  return (
    <section className="ui-container space-y-4 rounded-[26px] p-6">
      <dl className="grid gap-4 text-[12.5px] text-ink sm:grid-cols-3">
        <div>
          <dt className="text-[11px] text-ink-mute">Creator</dt>
          <dd className="mt-1 flex items-center gap-1 break-all font-mono text-[11px]">
            {submission.wallet} <CopyButton value={submission.wallet} label="Copy wallet" />
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-ink-mute">Review by</dt>
          <dd className="mt-1">{when(due)}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-ink-mute">Goes live</dt>
          <dd className="mt-1">{live ? when(live) : "No time picked: stays Upcoming"}</dd>
        </div>
      </dl>
      {live !== null && live <= now && (
        <p className="rounded-2xl border border-warning/30 bg-warning/[0.07] px-4 py-3 text-[11.5px] text-warning-ink">
          The creator&apos;s live time has passed. Unless you pick a later start below, minting opens as soon as you deploy.
        </p>
      )}
      {canSendBack && (
        <details>
          <summary className="cursor-pointer text-[11.5px] font-semibold text-ink-soft">Something to change? Send it back</summary>
          <div className="mt-3 space-y-3">
            <TextField label="What should the creator change?" multiline value={note} onChange={setNote} />
            <FormError message={error} />
            <button type="button" disabled={saving || !note.trim()} onClick={() => void send()} className="btn-soft h-11 px-5 text-[11px]">
              {saving && <Loader2 className="size-3.5 animate-spin" />} Send back
            </button>
          </div>
        </details>
      )}
    </section>
  );
}
