"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import Link from "@/components/ui/link";
import { DropStatusPill } from "@/components/launchpad/DropStatusPill";
import { dropStatus } from "@/components/launchpad/DropParts";
import { CollectionAvatar, FormError, Skeleton } from "@/components/marketplace/ui";
import { adminAuthHeaders, useAdminAuth } from "@/lib/hooks/useAdminAuth";
import { dropTab, type DropListing, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { useLaunchInfo, useNow } from "@/lib/launchpad/hooks";
import { dropState } from "@/lib/launchpad/schedule";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import { AriwaCollectionRow } from "./AriwaCollectionRow";
import { LaunchpadCollectionEditor } from "./LaunchpadCollectionEditor";

export type AdminRequest = <T>(path: string, init?: { method: string; body?: unknown }) => Promise<T>;

/** Signed calls to /api/admin/launchpad. */
export function useAdminRequest(): AdminRequest {
  const { getAdminAuth } = useAdminAuth();
  return useCallback(
    async <T,>(path: string, init?: { method: string; body?: unknown }) => {
      const isFile = init?.body instanceof Blob;
      const response = await fetch(`/api/admin/launchpad/${path}`, {
        method: init?.method,
        headers: { ...adminAuthHeaders(await getAdminAuth()), ...(isFile ? {} : { "Content-Type": "application/json" }) },
        body: isFile ? (init.body as Blob) : init?.body === undefined ? undefined : JSON.stringify(init.body),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || "The request failed. Please try again.");
      return body as T;
    },
    [getAdminAuth],
  );
}

export function LaunchpadCollections() {
  const request = useAdminRequest();
  const queryClient = useQueryClient();
  const [drops, setDrops] = useState<LaunchpadDrop[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The open editor: a collection's id, "new", or closed. */
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDrops((await request<{ collections: LaunchpadDrop[] }>("collections")).collections);
    } catch (loadError) {
      setError((loadError as Error).message);
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  const saved = useCallback(
    (drop: LaunchpadDrop) => {
      setDrops((current) => {
        const list = current ?? [];
        return list.some((entry) => entry.id === drop.id)
          ? list.map((entry) => (entry.id === drop.id ? drop : entry))
          : [drop, ...list];
      });
      void queryClient.invalidateQueries({ queryKey: ["launchpad", "collections"] });
    },
    [queryClient],
  );

  async function setStatus(drop: LaunchpadDrop, status: DropListing) {
    try {
      const { collection } = await request<{ collection: LaunchpadDrop }>(`collections/${drop.id}`, { method: "PATCH", body: { status } });
      saved(collection);
      toast.success(`${drop.name} is now ${status === "open" ? "Open" : "Upcoming"}.`);
    } catch (statusError) {
      toast.error((statusError as Error).message);
    }
  }

  async function remove(drop: LaunchpadDrop) {
    try {
      await request(`collections/${drop.id}`, { method: "DELETE" });
      setDrops((current) => current?.filter((entry) => entry.id !== drop.id) ?? null);
      setEditing(null);
      toast.success("Draft deleted.");
    } catch (deleteError) {
      toast.error((deleteError as Error).message);
    }
  }

  return (
    <div className="ui-container rounded-[26px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink/[0.08] px-6 py-4">
        <h3 className="font-header text-lg font-extrabold tracking-[-0.03em] text-ink">Collections</h3>
        <button type="button" onClick={() => setEditing(editing === "new" ? null : "new")} className="btn-ink h-10 px-4 text-[11px]">
          {editing === "new" ? "Close" : <><Plus className="size-3.5" /> New collection</>}
        </button>
      </div>

      {editing === "new" && (
        <LaunchpadCollectionEditor
          onSaved={saved}
          onDone={(drop) => setEditing(drop.id)}
        />
      )}

      {error && (
        <div className="space-y-3 p-6">
          <FormError message={error} />
          <button type="button" onClick={() => void load()} className="btn-soft h-10 px-4 text-[11px]">Try again</button>
        </div>
      )}
      {!drops && !error && <Skeleton className="m-6 h-16" />}
      {drops?.length === 0 && editing !== "new" && (
        <p className="px-6 py-8 text-[12px] text-ink-soft">No new collections yet. Add one to give it a page under /launchpad.</p>
      )}

      <ul className="divide-y divide-ink/[0.08]">
        {/* While a new collection is being deployed its draft stays in the form above. */}
        {drops?.map((drop) => (
          <li key={drop.id}>
            <Row
              drop={drop}
              open={editing === drop.id}
              onToggle={() => setEditing(editing === drop.id ? null : drop.id)}
              onStatus={(status) => setStatus(drop, status)}
            />
            {editing === drop.id && (
              <LaunchpadCollectionEditor
                drop={drop}
                onSaved={saved}
                onDelete={drop.contract_address ? undefined : () => void remove(drop)}
              />
            )}
          </li>
        ))}
        <li><AriwaCollectionRow /></li>
      </ul>
    </div>
  );
}

function Row({
  drop, open, onToggle, onStatus,
}: {
  drop: LaunchpadDrop;
  open: boolean;
  onToggle: () => void;
  onStatus: (status: DropListing) => Promise<void>;
}) {
  const [updating, setUpdating] = useState(false);
  const { data: info, isError } = useLaunchInfo(drop.contract_address);
  const now = useNow();
  const state = info && dropState(info, now);
  const soldOut = dropTab(drop.status, info) === "soldout";
  // The two switches are separate: say so when they disagree.
  const note =
    !drop.contract_address || soldOut
      ? null
      : drop.status === "upcoming" && state?.status === "live"
        ? "The mint schedule has started. Set this to Open to show the mint button."
        : drop.status === "upcoming" && state?.status === "ended"
          ? "The mint schedule has ended. Update the phases before opening it."
          : null;
  const status = !drop.contract_address
    ? { label: "Draft", tone: "closed" as const, detail: "" }
    : !drop.published
      ? { label: "Hidden", tone: "closed" as const, detail: "" }
      : dropStatus(state, isError, drop.status);

  return (
    <div className="flex flex-wrap items-center gap-3 px-6 py-4">
      <CollectionAvatar src={resolveMediaUrl(drop.image_url)} name={drop.name} className="size-11" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-semibold text-ink">{drop.name}</p>
        <p className="truncate font-mono text-[10.5px] text-ink-mute">
          /launchpad/{drop.slug}
          {info && ` · ${info.totalMinted} / ${info.maxSupply} minted`}
        </p>
        {note && <p className="mt-1 text-[11px] text-warning-ink">{note}</p>}
      </div>
      <DropStatusPill status={status} />
      {drop.contract_address && !soldOut && (
        <select
          aria-label={`Status of ${drop.name}`}
          value={drop.status}
          disabled={updating}
          onChange={async (event) => {
            setUpdating(true);
            await onStatus(event.target.value as DropListing);
            setUpdating(false);
          }}
          className="h-9 rounded-full border border-ink/10 bg-paper px-3 text-[11px] font-semibold text-ink disabled:opacity-50"
        >
          <option value="upcoming">Upcoming</option>
          <option value="open">Open</option>
        </select>
      )}
      {drop.contract_address && drop.published && (
        <Link href={`/launchpad/${drop.slug}`} target="_blank" className="btn-soft h-9 px-3.5 text-[11px]">View</Link>
      )}
      <button type="button" onClick={onToggle} aria-expanded={open} className="btn-soft h-9 px-3.5 text-[11px]">
        {open ? "Close" : drop.contract_address ? "Manage" : "Continue"}
      </button>
    </div>
  );
}
