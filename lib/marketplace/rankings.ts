/**
 * Collection rankings for the collections page: per-period volume, sales,
 * change against the previous period and a volume trend, all computed from
 * the marketplace's sale events. Pure (no `@/` imports) so the node test
 * runner can load it directly.
 */

export type RankingPeriod = "1h" | "6h" | "24h" | "7d" | "30d" | "all";

export const RANKING_PERIODS: { id: RankingPeriod; label: string; seconds: number | null }[] = [
  { id: "1h", label: "1h", seconds: 60 * 60 },
  { id: "6h", label: "6h", seconds: 6 * 60 * 60 },
  { id: "24h", label: "24h", seconds: 24 * 60 * 60 },
  { id: "7d", label: "7d", seconds: 7 * 24 * 60 * 60 },
  { id: "30d", label: "30d", seconds: 30 * 24 * 60 * 60 },
  { id: "all", label: "All", seconds: null },
];

/** Bars in each row's volume trend. */
export const TREND_BUCKETS = 24;

const DAY = 24 * 60 * 60;
const HOUR = 60 * 60;

/**
 * How much sale history each tier of ranking period needs. A period and the
 * one before it (for the change column) fit in one tier, so 1h, 6h and 24h
 * share a single cached query instead of each fetching their own.
 */
const SALES_LOOKBACK_TIERS = [2 * DAY, 14 * DAY, 60 * DAY];

/**
 * Seconds of sale history a period's ranking needs: the period plus the one
 * before it. Null when it needs everything ("All").
 */
export function salesLookback(period: RankingPeriod): number | null {
  const seconds = RANKING_PERIODS.find((p) => p.id === period)?.seconds ?? null;
  if (seconds === null) return null;
  return SALES_LOOKBACK_TIERS.find((tier) => tier >= 2 * seconds) ?? null;
}

/**
 * Where a sale scan with this lookback starts, as a timestamp. Rounded down to
 * the hour: it reads a little more history than asked for (never less), and
 * the start stays the same for an hour, so the block it maps to can be cached.
 */
export function salesScanStart(now: number, lookback: number): number {
  return Math.floor((now - lookback) / HOUR) * HOUR;
}

export interface SaleEvent {
  collection: string;
  timestamp: number;
  /** Sale price, or the summed prices when `count` sales are folded together. */
  price: bigint;
  currency: string;
  /** Sales this entry stands for (default 1): snapshots carry time buckets. */
  count?: number;
}

export interface PeriodStats {
  /** ETH value of the period's sales; null when a sale could not be converted to ETH. */
  volume: bigint | null;
  /** Same for the period just before; undefined for "all", which has none. */
  previousVolume: bigint | null | undefined;
  /** Sales in the period. */
  sales: number;
  /** ETH volume per equal slice of the period, oldest first. Unconvertible sales are left out. */
  trend: bigint[];
}

/** Converts a sale price to wei; undefined when no rate is known. */
export type ToEth = (price: bigint, currency: string) => bigint | undefined;

/**
 * Where a period starts and how long each trend bar is. "All" runs from the
 * first sale in `sales` (any collection, so every row shares one time axis)
 * to now.
 */
export function periodWindow(period: RankingPeriod, now: number, sales: readonly SaleEvent[]) {
  const seconds = RANKING_PERIODS.find((p) => p.id === period)?.seconds ?? null;
  if (seconds !== null) return { start: now - seconds, length: seconds };
  let first = now;
  for (const sale of sales) if (sale.timestamp < first) first = sale.timestamp;
  // At least an hour, so a single fresh sale still draws a sensible axis.
  const length = Math.max(60 * 60, now - first);
  return { start: now - length, length };
}

const empty = (period: RankingPeriod): PeriodStats => ({
  volume: 0n,
  previousVolume: period === "all" ? undefined : 0n,
  sales: 0,
  trend: Array.from({ length: TREND_BUCKETS }, () => 0n),
});

/** Period stats for every collection that appears in `sales`, keyed by lower-case address. */
export function periodStats(
  sales: readonly SaleEvent[],
  period: RankingPeriod,
  now: number,
  toEth: ToEth,
): Map<string, PeriodStats> {
  const { start, length } = periodWindow(period, now, sales);
  const previousStart = start - length;
  const bucket = length / TREND_BUCKETS;
  const out = new Map<string, PeriodStats>();

  for (const sale of sales) {
    if (sale.timestamp > now) continue;
    const key = sale.collection.toLowerCase();
    let stats = out.get(key);
    if (!stats) {
      stats = empty(period);
      out.set(key, stats);
    }
    const eth = toEth(sale.price, sale.currency);

    if (sale.timestamp >= start) {
      stats.sales += sale.count ?? 1;
      stats.volume = eth === undefined || stats.volume === null ? null : stats.volume + eth;
      if (eth !== undefined) {
        const index = Math.min(TREND_BUCKETS - 1, Math.max(0, Math.floor((sale.timestamp - start) / bucket)));
        stats.trend[index] += eth;
      }
    } else if (period !== "all" && sale.timestamp >= previousStart) {
      const previous = stats.previousVolume as bigint | null;
      stats.previousVolume = eth === undefined || previous === null ? null : previous + eth;
    }
  }
  return out;
}

/** Stats for a collection with no sales at all. */
export function emptyPeriodStats(period: RankingPeriod): PeriodStats {
  return empty(period);
}

/**
 * Percent change from the previous period, e.g. 12.5 for +12.5%. Null when
 * there is nothing to compare: no previous period, no previous volume, or a
 * volume that could not be converted.
 */
export function volumeChange(volume: bigint | null, previous: bigint | null | undefined): number | null {
  if (volume === null || previous === null || previous === undefined || previous === 0n) return null;
  return Number(((volume - previous) * 10_000n) / previous) / 100;
}

/** "+12.5%", "-3%", "0%": one decimal below 100%, none above. */
export function formatChange(change: number): string {
  const abs = Math.abs(change);
  const digits = abs >= 100 ? 0 : 1;
  const text = abs.toLocaleString("en-US", { maximumFractionDigits: digits });
  if (text === "0") return "0%";
  return `${change > 0 ? "+" : "-"}${text}%`;
}

/**
 * Leading term of a ranking sort: pinned rows come first, whatever column or
 * direction is sorted. 0 when both or neither are pinned, so the rest of the
 * comparator decides.
 */
export function comparePinned(a: boolean, b: boolean): number {
  return Number(b) - Number(a);
}

/**
 * Compare two optional values for a ranking sort. Missing values always sink
 * to the bottom, whichever way the column is sorted.
 */
export function compareRanked(
  a: bigint | number | null | undefined,
  b: bigint | number | null | undefined,
  dir: "asc" | "desc",
): number {
  const missingA = a === null || a === undefined;
  const missingB = b === null || b === undefined;
  if (missingA || missingB) return missingA === missingB ? 0 : missingA ? 1 : -1;
  if (a === b) return 0;
  const asc = a < b ? -1 : 1;
  return dir === "asc" ? asc : -asc;
}
