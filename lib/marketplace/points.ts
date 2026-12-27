/**
 * Marketplace points: shared types, validation and scoring helpers.
 *
 * Points are wallet credits earned from marketplace activity. The ARIWA
 * collection and ARIWA token trades share the `ariwa` scope with its own
 * interval and rules; every other launched collection shares the global
 * `other` scope. A single on-chain event belongs to exactly one scope and is
 * recorded once under its log key (tx hash + log index).
 *
 * Pure apart from zod so the node test runner can load it directly.
 */
import { z } from "zod";
import type { PointsIngestEvent } from "./snapshot.ts";

export const MARKETPLACE_POINTS_MIGRATION =
  "migrations/0001_init.sql";

export const POINT_SCOPES_TABLE = "marketplace_point_scopes";
export const POINT_RULES_TABLE = "marketplace_point_rules";
export const POINT_EVENTS_TABLE = "marketplace_point_events";
export const POINT_BALANCES_VIEW = "marketplace_point_balances";
export const POINT_SYNC_TABLE = "marketplace_point_sync";
export const POINT_LEADERBOARD_RPC = "marketplace_points_leaderboard";
export const POINT_EXPORT_RPC = "marketplace_points_export";

export const POINT_SCOPES = ["ariwa", "other"] as const;
export type PointScope = (typeof POINT_SCOPES)[number];

export const POINT_WINDOW_HOURS_MIN = 1;
export const POINT_WINDOW_HOURS_MAX = 8760;
export const DEFAULT_POINT_WINDOW_HOURS = 24;

export const POINT_SCOPE_META: Record<
  PointScope,
  { label: string; shortLabel: string; description: string }
> = {
  ariwa: {
    label: "ARIWA collection & token",
    shortLabel: "ARIWA points",
    description:
      "Activity on the ARIWA collection and ARIWA token trades, with one shared award interval and point rules.",
  },
  other: {
    label: "Other collections",
    shortLabel: "Marketplace points",
    description:
      "Activity on every other launched collection, combined into one balance and one shared award interval.",
  },
};

export const POINT_ACTIVITIES = [
  "sale",
  "sell",
  "token_buy",
  "token_sell",
  "listing",
  "offer",
  "collection_offer",
  "transfer",
  "mint",
] as const;
export type PointActivity = (typeof POINT_ACTIVITIES)[number];

export const POINT_ACTIVITY_META: Record<
  PointActivity,
  { label: string; description: string; creditedTo: string }
> = {
  sale: {
    label: "Buy",
    description: "A buyer purchases a listed item or an accepted offer.",
    creditedTo: "Buyer",
  },
  sell: {
    label: "Sell",
    description: "A seller's item sells to a buyer.",
    creditedTo: "Seller",
  },
  token_buy: {
    label: "Buy ARIWA token",
    description: "A wallet buys ARIWA on the swap pool with ETH.",
    creditedTo: "Buyer",
  },
  token_sell: {
    label: "Sell ARIWA token",
    description: "A wallet sells ARIWA on the swap pool for ETH.",
    creditedTo: "Seller",
  },
  listing: {
    label: "List an item",
    description: "A seller's listing stays open for 1 hour, or sells sooner.",
    creditedTo: "Seller",
  },
  offer: {
    label: "Make an item offer",
    description: "An offer on a single item stays open for 1 hour, or is accepted sooner. It must be at least 10% of the floor.",
    creditedTo: "Bidder",
  },
  collection_offer: {
    label: "Make a collection offer",
    description: "An offer on any item of a collection stays open for 1 hour, or is accepted sooner. It must be at least 10% of the floor.",
    creditedTo: "Bidder",
  },
  transfer: {
    label: "Transfer an NFT",
    description: "A wallet sends an NFT to another wallet.",
    creditedTo: "Sender",
  },
  mint: {
    label: "Mint an NFT",
    description: "A wallet mints an item from a launched collection.",
    creditedTo: "Recipient",
  },
};

/** Awarded by the market indexer after POINTS_HOLD_SECONDS, not when they happen. */
export const HELD_ACTIVITIES = ["listing", "offer", "collection_offer"] as const satisfies readonly PointActivity[];

export interface PointScopeConfig {
  scope: PointScope;
  enabled: boolean;
  /**
   * Rolling award interval in hours. A wallet earns each activity rule once per
   * interval in this pool; activity older than the interval does not qualify.
   */
  windowHours: number;
  updatedAt?: string | null;
}

/** Clamp a stored/requested interval to the supported whole-hour range. */
export function normalizePointWindowHours(value: unknown): number {
  const hours = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(hours)) return DEFAULT_POINT_WINDOW_HOURS;
  return Math.min(
    POINT_WINDOW_HOURS_MAX,
    Math.max(POINT_WINDOW_HOURS_MIN, Math.round(hours)),
  );
}

export interface PointRule {
  id: string;
  scope: PointScope;
  activity: PointActivity;
  points: number;
  enabled: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface PointEvent {
  id?: number;
  eventKey: string;
  wallet: string;
  scope: PointScope;
  activity: PointActivity;
  collection: string;
  tokenId: string | null;
  points: number;
  ruleId?: string | null;
  txHash: string;
  blockNumber: number | null;
  eventTimestamp: number;
  createdAt?: string | null;
}

export interface WalletPoints {
  ariwa: number;
  other: number;
  total: number;
}

export interface PointSyncState {
  lastSyncedAt: number | null;
  lastError: string | null;
}

export interface PointsApiResponse {
  setupRequired?: boolean;
  migration?: string;
  scopes: PointScopeConfig[];
  rules: PointRule[];
  wallet: WalletPoints | null;
  events: PointEvent[];
  sync?: PointSyncState & { skipped?: boolean; awarded?: number; scanned?: number };
}

/** One wallet on the combined-points leaderboard. */
export interface PointLeaderboardEntry {
  rank: number;
  wallet: string;
  points: number;
}

export interface PointLeaderboardResponse {
  data: PointLeaderboardEntry[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  setupRequired?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const windowHoursSchema = z
  .number()
  .int("Use whole hours")
  .min(POINT_WINDOW_HOURS_MIN, `At least ${POINT_WINDOW_HOURS_MIN} hour`)
  .max(POINT_WINDOW_HOURS_MAX, `At most ${POINT_WINDOW_HOURS_MAX} hours`);

export const scopeUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    windowHours: windowHoursSchema.optional(),
  })
  .refine(
    (data) => data.enabled !== undefined || data.windowHours !== undefined,
    { message: "Nothing to update" },
  );

export type ScopeUpdateInput = z.output<typeof scopeUpdateSchema>;

/** ARIWA token rules belong to the ARIWA pool only. */
export function isPointActivityAllowedForScope(
  scope: PointScope,
  activity: PointActivity,
): boolean {
  if (activity === "token_buy" || activity === "token_sell") return scope === "ariwa";
  return true;
}

export const ruleCreateSchema = z
  .object({
    scope: z.enum(POINT_SCOPES),
    activity: z.enum(POINT_ACTIVITIES),
    points: z.number().int().min(1, "At least 1 point").max(1_000_000, "At most 1,000,000 points"),
    enabled: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (!isPointActivityAllowedForScope(data.scope, data.activity)) {
      ctx.addIssue({
        code: "custom",
        path: ["activity"],
        message: "ARIWA token rules can only belong to the ARIWA pool.",
      });
    }
  });

export type RuleCreateInput = z.output<typeof ruleCreateSchema>;

export const ruleUpdateSchema = z
  .object({
    points: z.number().int().min(1, "At least 1 point").max(1_000_000, "At most 1,000,000 points").optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (data) => data.points !== undefined || data.enabled !== undefined,
    { message: "Nothing to update" },
  );

export type RuleUpdateInput = z.output<typeof ruleUpdateSchema>;

/* -------------------------------------------------------------------------- */
/* Scoring                                                                    */
/* -------------------------------------------------------------------------- */

/** Unique ledger key for one activity side of a chain log. */
export function pointEventKey(txHash: string, logIndex: number, activity: PointActivity): string {
  return `${txHash}:${logIndex}:${activity}`;
}

export interface AwardableEvent {
  eventKey: string;
  kind: PointActivity;
  collection: string;
  /** Explicit scope for non-collection activity such as ARIWA token swaps. */
  scope?: PointScope;
  /** Used only as the fallback when no ARIWA contract address is configured. */
  collectionSlug?: string | null;
  from?: string | null;
  to?: string | null;
  tokenId?: bigint | string | null;
  txHash?: string;
  blockNumber?: bigint | number | null;
  /** Unix seconds of the block the event landed in. */
  timestamp: number;
}

const ZERO_ADDRESS = /^0x0{40}$/i;

/**
 * Which scope a collection belongs to. When the ARIWA launchpad contract is
 * known only that exact address is ARIWA's; otherwise the collection slug is
 * the fallback (matching lib/marketplace/config.isAriwaCollection).
 */
export function classifyPointScope(
  collection: string | { address: string; slug?: string | null },
  options: { ariwaAddress?: string | null; ariwaSlug?: string | null } = {},
): PointScope {
  const address = typeof collection === "string" ? collection : collection.address;
  const slug = typeof collection === "string" ? undefined : collection.slug;
  if (options.ariwaAddress) {
    return address.toLowerCase() === options.ariwaAddress.toLowerCase() ? "ariwa" : "other";
  }
  const expectedSlug = (options.ariwaSlug ?? "ariwa").toLowerCase();
  return slug?.toLowerCase() === expectedSlug ? "ariwa" : "other";
}

/** The wallet that performed the activity and should receive its points. */
export function activityWallet(event: Pick<AwardableEvent, "kind" | "from" | "to">): string | null {
  const actor =
    event.kind === "sale" || event.kind === "mint"
      ? event.to
      : event.kind === "sell" ||
          event.kind === "token_buy" ||
          event.kind === "token_sell" ||
          event.kind === "listing" ||
          event.kind === "offer" ||
          event.kind === "collection_offer" ||
          event.kind === "transfer"
        ? event.from
        : undefined;
  if (!actor || ZERO_ADDRESS.test(actor)) return null;
  return actor.toLowerCase();
}

/** Whether a unix-second event timestamp falls inside the rolling interval. */
export function eventWithinWindow(
  timestamp: number,
  window: Pick<PointScopeConfig, "windowHours">,
  now = Math.floor(Date.now() / 1000),
): boolean {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return false;
  const seconds = normalizePointWindowHours(window.windowHours) * 3600;
  // Allow a small clock skew for a block timestamp just ahead of the API server.
  return timestamp >= now - seconds && timestamp <= now + 300;
}

/** Ledger lookup key for a wallet's activity inside one pool. */
export function pointAwardKey(
  wallet: string,
  scope: PointScope,
  activity: PointActivity,
): string {
  return `${wallet.toLowerCase()}|${scope}|${activity}`;
}

/**
 * A wallet earns one activity's points once per rolling interval. The next
 * award is allowed only once a full interval has elapsed since the previous
 * award for the same wallet, pool and activity.
 */
export function canAwardWithinInterval(
  lastAwardedAt: number | null | undefined,
  timestamp: number,
  windowHours: number,
): boolean {
  if (lastAwardedAt === null || lastAwardedAt === undefined) return true;
  if (!Number.isFinite(lastAwardedAt) || !Number.isFinite(timestamp)) return false;
  const seconds = normalizePointWindowHours(windowHours) * 3600;
  return timestamp - lastAwardedAt >= seconds;
}

/**
 * Open whenever the pool is enabled; intervals apply per wallet award. */
export function pointScopeStatus(
  config: Pick<PointScopeConfig, "enabled">,
): "disabled" | "open" {
  return config.enabled ? "open" : "disabled";
}

export function isPointScopeOpen(config: Pick<PointScopeConfig, "enabled">): boolean {
  return pointScopeStatus(config) === "open";
}

export interface ResolvedPointAward {
  scope: PointScope;
  activity: PointActivity;
  wallet: string;
  points: number;
  ruleId: string | null;
}

/** The active rule (enabled with a positive award) for a scope and activity. */
export function findPointRule<
  T extends Pick<PointRule, "scope" | "activity" | "points" | "enabled">,
>(rules: readonly T[], scope: PointScope, activity: PointActivity): T | undefined {
  return rules.find(
    (entry) =>
      entry.scope === scope &&
      entry.activity === activity &&
      entry.enabled !== false &&
      entry.points > 0,
  );
}

/**
 * Decide whether an event earns points and for whom. Exactly one scope is
 * considered (the collection's own), so the same activity can never be
 * awarded in both the ARIWA and the other-collections pool.
 */
export function resolvePointAward(
  event: AwardableEvent,
  scopes: readonly PointScopeConfig[],
  rules: readonly Pick<PointRule, "id" | "scope" | "activity" | "points" | "enabled">[],
  options: { ariwaAddress?: string | null; ariwaSlug?: string | null; now?: number } = {},
): ResolvedPointAward | null {
  const scope =
    event.scope ??
    classifyPointScope(
      { address: event.collection, slug: event.collectionSlug },
      options,
    );
  const config = scopes.find((entry) => entry.scope === scope);
  if (!config || !config.enabled) return null;
  if (!eventWithinWindow(event.timestamp, config, options.now)) return null;
  const rule = rules.find(
    (entry) =>
      entry.scope === scope &&
      entry.activity === event.kind &&
      entry.enabled !== false &&
      entry.points > 0,
  );
  if (!rule) return null;
  const wallet = activityWallet(event);
  if (!wallet) return null;
  return {
    scope,
    activity: event.kind,
    wallet,
    points: rule.points,
    ruleId: rule.id ?? null,
  };
}

/** An event and the award it resolved to, before interval checks. */
export type AwardCandidate = { event: AwardableEvent; award: ResolvedPointAward };

/** The indexer's wire format for one resolved award. */
export function toIngestEvent({ event, award }: AwardCandidate): PointsIngestEvent {
  return {
    event_key: event.eventKey,
    scope: award.scope,
    activity: award.activity,
    wallet: award.wallet,
    collection: event.collection.toLowerCase(),
    token_id: event.tokenId !== undefined && event.tokenId !== null ? String(event.tokenId) : null,
    tx_hash: event.txHash ?? event.eventKey.split(":")[0],
    block_number: Number(event.blockNumber ?? 0),
    timestamp: event.timestamp,
  };
}

/* -------------------------------------------------------------------------- */
/* Formatting                                                                 */
/* -------------------------------------------------------------------------- */

export function formatPoints(points: number | null | undefined): string {
  if (points === undefined || points === null || !Number.isFinite(points)) return "0";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Math.max(0, Math.round(points)));
}

export function emptyWalletPoints(): WalletPoints {
  return { ariwa: 0, other: 0, total: 0 };
}

export function sumWalletPoints(
  rows: readonly { scope: string; points: number | string }[],
): WalletPoints {
  const wallet = emptyWalletPoints();
  for (const row of rows) {
    const amount = Number(row.points) || 0;
    if (row.scope === "ariwa") wallet.ariwa += amount;
    else if (row.scope === "other") wallet.other += amount;
  }
  wallet.total = wallet.ariwa + wallet.other;
  return wallet;
}

/** Human summary of a scope interval, e.g. "One award per activity every 24 hours". */
export function describePointWindow(
  window: Pick<PointScopeConfig, "enabled" | "windowHours">,
): string {
  if (!window.enabled) return "Disabled";
  const hours = normalizePointWindowHours(window.windowHours);
  return `One award per activity every ${hours} hour${hours === 1 ? "" : "s"}`;
}
