/**
 * How marketplace events are grouped, for the indexer (what it keeps) and the
 * activity tables (what they show). Pure, no `@/` imports: loaded by the
 * Worker, the app and the node tests.
 */
import type { ActivityItem, ActivityKind } from "./types";

export type ActivityGroup = "sale" | "listing" | "offer";

export const GROUP_KINDS = {
  sale: ["sale"],
  listing: ["listing", "listing_cancelled"],
  offer: ["offer", "collection_offer", "offer_cancelled"],
} as const satisfies Record<ActivityGroup, readonly ActivityKind[]>;

export const ACTIVITY_GROUPS = Object.keys(GROUP_KINDS) as ActivityGroup[];

/** Undefined for transfers and mints, which are not marketplace events. */
export const groupOf = (kind: string): ActivityGroup | undefined =>
  ACTIVITY_GROUPS.find((group) => (GROUP_KINDS[group] as readonly string[]).includes(kind));

/**
 * The first `limit` rows of each group, order kept. Offers cost nothing to
 * make and cancel, so one shared limit lets them push every sale out.
 */
export function newestPerGroup<T>(rows: readonly T[], kindOf: (row: T) => string, limit: number): T[] {
  const counts = new Map<ActivityGroup | undefined, number>();
  return rows.filter((row) => {
    const group = groupOf(kindOf(row));
    const count = (counts.get(group) ?? 0) + 1;
    counts.set(group, count);
    return count <= limit;
  });
}

/** Groups with too few rows here to fill the first screen of a table. */
export function thinGroups(
  items: readonly Pick<ActivityItem, "kind">[],
  wanted: readonly ActivityGroup[],
  enough: number,
): ActivityGroup[] {
  return wanted.filter((group) => items.filter((item) => groupOf(item.kind) === group).length < enough);
}

/** Without cancellations and the offers they cancelled. `hidden` counts the removed rows. */
export function foldCancelledOffers<T extends Pick<ActivityItem, "kind" | "offerId">>(
  items: readonly T[],
): { items: T[]; hidden: number } {
  const cancelled = new Set(items.filter((i) => i.kind === "offer_cancelled").map((i) => i.offerId));
  const kept = items.filter(
    (i) =>
      i.kind !== "offer_cancelled" &&
      !((i.kind === "offer" || i.kind === "collection_offer") && i.offerId !== undefined && cancelled.has(i.offerId)),
  );
  return { items: kept, hidden: items.length - kept.length };
}

/** Join lists read from different sources, dropping repeated events. */
export function joinActivity(lists: readonly (readonly ActivityItem[] | undefined)[]): ActivityItem[] {
  const byKey = new Map<string, ActivityItem>();
  for (const list of lists) for (const item of list ?? []) if (!byKey.has(item.key)) byKey.set(item.key, item);
  return [...byKey.values()].sort((a, b) =>
    a.blockNumber === b.blockNumber ? b.logIndex - a.logIndex : a.blockNumber > b.blockNumber ? -1 : 1,
  );
}
