"use client";

import { Plus } from "lucide-react";
import Link from "@/components/ui/link";
import { CollectionAvatar, FormError, Skeleton } from "@/components/marketplace/ui";
import type { LaunchpadDrop } from "@/lib/launchpad/drops";
import { useLaunchInfo } from "@/lib/launchpad/hooks";
import { formatCount } from "@/lib/marketplace/format";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import { AriwaCollectionRow } from "./AriwaCollectionRow";
import { DropStatusControl } from "./LaunchpadStatusControl";
import { useAdminDrops } from "./useLaunchpadAdmin";

export function LaunchpadCollections() {
  const { data: drops, error, isFetching, refetch } = useAdminDrops();

  return (
    <div className="ui-container rounded-[26px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.08] px-6 py-4">
        <h3 className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Collections</h3>
        <Link href="/admin/launchpad/new" className="btn-ink h-10 px-4 text-[11px]">
          <Plus className="size-3.5" /> New collection
        </Link>
      </div>

      {error && !isFetching && (
        <div className="space-y-3 p-6">
          <FormError message={error.message} />
          <button type="button" onClick={() => void refetch()} className="btn-soft h-10 px-4 text-[11px]">Try again</button>
        </div>
      )}
      {!drops && (isFetching || !error) && <Skeleton className="m-6 h-16" />}
      {drops?.length === 0 && (
        <p className="px-6 py-8 text-[12px] text-ink-soft">No new collections yet. Add one to give it a page under /launchpad.</p>
      )}

      <ul className="divide-y divide-ink/[0.08]">
        {drops?.map((drop) => <Row key={drop.id} drop={drop} />)}
        <li><AriwaCollectionRow /></li>
      </ul>
    </div>
  );
}

function Row({ drop }: { drop: LaunchpadDrop }) {
  const { data: info } = useLaunchInfo(drop.contract_address);
  const href = `/admin/launchpad/${drop.id}`;
  return (
    <li className="flex flex-wrap items-center gap-3 px-6 py-4">
      <Link href={href} className="group flex min-w-48 flex-1 items-center gap-3">
        <CollectionAvatar src={resolveMediaUrl(drop.image_url)} name={drop.name} className="size-11" />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-semibold text-ink group-hover:text-iris">{drop.name}</span>
          <span className="block truncate font-mono text-[10.5px] text-ink-mute">
            /launchpad/{drop.slug}
            {info && ` · ${formatCount(info.totalMinted)} / ${formatCount(info.maxSupply)} minted`}
          </span>
        </span>
      </Link>
      <DropStatusControl drop={drop} />
      <Link href={href} className="btn-soft h-9 px-3.5 text-[11px]">{drop.contract_address ? "Manage" : "Continue"}</Link>
    </li>
  );
}
