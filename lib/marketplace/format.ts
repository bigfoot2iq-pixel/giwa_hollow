/**
 * Display helpers for prices, addresses and times on marketplace screens.
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */
import { formatUnits, parseUnits } from "viem";

/**
 * Format a token amount for a price tag. Small values keep enough significant
 * digits to stay honest (0.00042 ETH, never "0"), large ones compact
 * (12.4K ARIWA).
 */
export function formatAmount(value: bigint | undefined | null, decimals = 18, options: { compact?: boolean } = {}) {
  if (value === undefined || value === null) return "—";
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const raw = formatUnits(abs, decimals);
  const numeric = Number(raw);
  let out: string;

  if (abs === 0n) {
    out = "0";
  } else if (numeric >= 1_000_000 || (options.compact !== false && numeric >= 10_000)) {
    out = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(numeric);
  } else if (numeric >= 1) {
    // `compact: false` is used for totals and fee breakdowns: keep it exact.
    const fractionDigits = options.compact === false ? 6 : numeric >= 100 ? 2 : 4;
    out = new Intl.NumberFormat("en-US", { maximumFractionDigits: fractionDigits }).format(numeric);
  } else {
    // 3 significant digits below 1 (6 when exact), capped at 8 decimals.
    const [, fraction = ""] = raw.split(".");
    const firstNonZero = fraction.search(/[1-9]/);
    if (firstNonZero === -1 || firstNonZero >= 8) {
      out = "<0.00000001";
    } else {
      const digits = Math.min(8, firstNonZero + (options.compact === false ? 6 : 3));
      out = trimZeros(`0.${fraction.slice(0, digits)}`);
    }
  }

  return negative ? `-${out}` : out;
}

function trimZeros(value: string) {
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

/** Full-precision amount for titles/tooltips. */
export function formatAmountFull(value: bigint, decimals = 18) {
  return trimZeros(formatUnits(value, decimals));
}

/**
 * Parse a user-typed price. Returns null for empty, malformed, zero or
 * over-precise input instead of throwing.
 */
export function parseAmountInput(input: string, decimals = 18): bigint | null {
  const value = input.trim().replace(/,/g, "");
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value)) return null;
  const [, fraction = ""] = value.split(".");
  if (fraction.length > decimals) return null;
  try {
    const parsed = parseUnits(value, decimals);
    return parsed > 0n ? parsed : null;
  } catch {
    return null;
  }
}

export function shortAddress(address?: string | null, size = 4) {
  if (!address) return "—";
  return `${address.slice(0, 2 + size)}…${address.slice(-size)}`;
}

export function sameAddress(a?: string | null, b?: string | null) {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

/** "3m ago", "2h ago", "5d ago". `now` in seconds. */
export function timeAgo(timestamp: number, now = Math.floor(Date.now() / 1000)) {
  const delta = Math.max(0, now - timestamp);
  if (delta < 45) return "just now";
  if (delta < 3600) return `${Math.max(1, Math.round(delta / 60))}m ago`;
  if (delta < 86_400) return `${Math.round(delta / 3600)}h ago`;
  if (delta < 30 * 86_400) return `${Math.round(delta / 86_400)}d ago`;
  if (delta < 365 * 86_400) return `${Math.round(delta / (30 * 86_400))}mo ago`;
  return `${Math.round(delta / (365 * 86_400))}y ago`;
}

/** "in 3d", "in 4h", "in 12m", "expired". `now` in seconds. */
export function timeLeft(expiry: number, now = Math.floor(Date.now() / 1000)) {
  const delta = expiry - now;
  if (delta <= 0) return "expired";
  if (delta < 3600) return `in ${Math.max(1, Math.ceil(delta / 60))}m`;
  if (delta < 86_400) return `in ${Math.round(delta / 3600)}h`;
  if (delta < 60 * 86_400) return `in ${Math.round(delta / 86_400)}d`;
  return `in ${Math.round(delta / (30 * 86_400))}mo`;
}

export function formatBps(bps: number) {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, "")}%`;
}

export function formatCount(value: number | bigint | undefined | null) {
  if (value === undefined || value === null) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n >= 10_000
    ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n)
    : new Intl.NumberFormat("en-US").format(n);
}

export function formatTokenId(tokenId: bigint | number | string) {
  const s = String(tokenId);
  return s.length > 10 ? `${s.slice(0, 5)}…${s.slice(-4)}` : s;
}
