"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { EmptyState, Skeleton } from "@/components/marketplace/ui";
import Link from "@/components/ui/link";
import { CreateCollection } from "./LaunchpadCollectionCreate";
import { ManageCollection } from "./LaunchpadCollectionManage";
import { ReviewSubmission } from "./LaunchpadSubmissionReview";
import { useAdminDrops, useAdminSubmissions } from "./useLaunchpadAdmin";

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="page-shell">
      <div className="mx-auto max-w-4xl">
        <Link href="/admin" className="mb-5 inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-mute transition hover:text-iris">
          <ArrowLeft className="size-3.5" /> All collections
        </Link>
        {children}
      </div>
    </div>
  );
}

/** /admin/launchpad/new. */
export function NewCollection() {
  const router = useRouter();
  return (
    <Shell>
      <CreateCollection onDeployed={(drop) => router.replace(`/admin/launchpad/${drop.id}`)} />
    </Shell>
  );
}

/** /admin/launchpad/submissions/<id>. */
export function SubmissionPage({ id }: { id: string }) {
  return <Shell><ReviewSubmission id={id} /></Shell>;
}

/** /admin/launchpad/<id>: a draft continues where it was left, the rest is managed. */
export function CollectionPage({ id }: { id: string }) {
  const { data, error, isFetching, refetch } = useAdminDrops();
  const submissions = useAdminSubmissions();
  const drop = data?.find((entry) => entry.id === id);
  // A draft made from a submission needs the rest of what the creator sent.
  const submission = submissions.data?.find((entry) => entry.collection_id === id);

  let content: ReactNode;
  if (drop?.contract_address) {
    content = <ManageCollection key={id} drop={drop} />;
  } else if (drop && !submissions.isLoading) {
    content = submission ? <ReviewSubmission key={id} id={submission.id} /> : <CreateCollection key={id} drop={drop} />;
  } else if (error && !isFetching) {
    content = (
      <EmptyState
        title="The collection could not be loaded"
        body={error.message}
        action={<button type="button" onClick={() => void refetch()} className="btn-ink h-11 px-5 text-[11px]">Try again</button>}
      />
    );
  } else if (data && !drop) {
    content = <EmptyState title="No collection here" body="It may have been deleted." />;
  } else {
    content = <Skeleton className="h-96 rounded-[26px]" />;
  }
  return <Shell>{content}</Shell>;
}
