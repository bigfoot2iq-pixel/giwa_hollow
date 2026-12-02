import assert from "node:assert/strict";
import test from "node:test";
import {
  RANKING_PERIODS,
  TREND_BUCKETS,
  compareRanked,
  comparePinned,
  formatChange,
  periodStats,
  periodWindow,
  salesLookback,
  salesScanStart,
  volumeChange,
  type SaleEvent,
} from "./rankings.ts";

const ETH = "0x0000000000000000000000000000000000000000";
const ARIWA = "0x00000000000000000000000000000000000000aa";
const A = "0x00000000000000000000000000000000000000A1";
const B = "0x00000000000000000000000000000000000000b2";
const NOW = 1_800_000_000;
const HOUR = 3600;
const DAY = 24 * HOUR;
const e = (n: number) => BigInt(n) * 10n ** 18n;

// 1 ARIWA = 0.001 ETH; any other currency has no rate.
const toEth = (price: bigint, currency: string) =>
  currency === ETH ? price : currency === ARIWA ? price / 1000n : undefined;

const sale = (collection: string, ago: number, price: bigint, currency = ETH): SaleEvent => ({
  collection,
  timestamp: NOW - ago,
  price,
  currency,
});

test("rankings: period volume, sales and the previous period", () => {
  const sales = [
    sale(A, HOUR, e(1)),
    sale(A, 2 * HOUR, e(2000), ARIWA),
    sale(A, DAY + HOUR, e(4)), // previous 24h
    sale(A, 3 * DAY, e(9)), // older than both
    sale(B, 10 * DAY, e(5)),
  ];
  const stats = periodStats(sales, "24h", NOW, toEth);
  const a = stats.get(A.toLowerCase())!;
  assert.equal(a.sales, 2);
  assert.equal(a.volume, e(3));
  assert.equal(a.previousVolume, e(4));
  assert.equal(a.trend.length, TREND_BUCKETS);
  assert.equal(a.trend.reduce((sum, v) => sum + v, 0n), e(3));

  const b = stats.get(B.toLowerCase())!;
  assert.equal(b.sales, 0);
  assert.equal(b.volume, 0n);

  const all = periodStats(sales, "all", NOW, toEth).get(A.toLowerCase())!;
  assert.equal(all.sales, 4);
  assert.equal(all.volume, e(16));
  assert.equal(all.previousVolume, undefined);
});

test("rankings: an unconvertible sale makes the volume unknown, not zero", () => {
  const stats = periodStats([sale(A, HOUR, e(1)), sale(A, 2 * HOUR, e(5), "0xdead")], "24h", NOW, toEth);
  const a = stats.get(A.toLowerCase())!;
  assert.equal(a.volume, null);
  assert.equal(a.sales, 2);
  // The trend keeps what it can convert.
  assert.equal(a.trend.reduce((sum, v) => sum + v, 0n), e(1));
});

test("rankings: trend buckets run oldest to newest", () => {
  const stats = periodStats([sale(A, 23.5 * HOUR, e(1)), sale(A, 10, e(2))], "24h", NOW, toEth);
  const trend = stats.get(A.toLowerCase())!.trend;
  assert.equal(trend[0], e(1));
  assert.equal(trend[TREND_BUCKETS - 1], e(2));
});

test("rankings: the all-time window starts at the first sale", () => {
  const window = periodWindow("all", NOW, [sale(A, 5 * DAY, 1n), sale(B, 2 * DAY, 1n)]);
  assert.equal(window.start, NOW - 5 * DAY);
  assert.equal(periodWindow("all", NOW, []).length, HOUR);
  assert.equal(periodWindow("7d", NOW, []).start, NOW - 7 * DAY);
});

test("rankings: volume change and its label", () => {
  assert.equal(volumeChange(e(3), e(2)), 50);
  assert.equal(volumeChange(e(1), e(4)), -75);
  assert.equal(volumeChange(e(1), 0n), null);
  assert.equal(volumeChange(null, e(1)), null);
  assert.equal(volumeChange(e(1), undefined), null);
  assert.equal(formatChange(12.345), "+12.3%");
  assert.equal(formatChange(-75), "-75%");
  assert.equal(formatChange(250.4), "+250%");
  assert.equal(formatChange(0.01), "0%");
});

test("rankings: a pinned row leads in both directions and ties fall through", () => {
  const rows = [
    { name: "a", pinned: false, volume: 9n },
    { name: "own", pinned: true, volume: 0n },
    { name: "b", pinned: false, volume: 5n },
  ];
  const names = (dir: "asc" | "desc") =>
    [...rows]
      .sort((x, y) => comparePinned(x.pinned, y.pinned) || compareRanked(x.volume, y.volume, dir))
      .map((r) => r.name);
  assert.deepEqual(names("desc"), ["own", "a", "b"]);
  assert.deepEqual(names("asc"), ["own", "b", "a"]);
  assert.equal(comparePinned(false, false), 0);
  assert.equal(comparePinned(true, true), 0);
});

test("rankings: missing values sink in both directions", () => {
  // (Array#sort moves `undefined` to the end by itself, so test with null.)
  const values = [2n, null, 5n, 1n];
  assert.deepEqual([...values].sort((a, b) => compareRanked(a, b, "desc")), [5n, 2n, 1n, null]);
  assert.deepEqual([...values].sort((a, b) => compareRanked(a, b, "asc")), [1n, 2n, 5n, null]);
  assert.equal(compareRanked(undefined, 1, "asc"), 1);
  assert.equal(compareRanked(1, undefined, "desc"), -1);
});

test("rankings: the sale history a period needs covers it and the period before", () => {
  for (const { id, seconds } of RANKING_PERIODS) {
    const lookback = salesLookback(id);
    if (seconds === null) {
      assert.equal(lookback, null, `${id} needs the whole history`);
    } else {
      // "change" compares against the previous period, so twice the period at least.
      assert.ok(lookback !== null && lookback >= 2 * seconds, `${id} lookback ${lookback} < 2 x ${seconds}`);
    }
  }
  // Periods share a few tiers, so switching 1h / 6h / 24h reuses one cached query.
  assert.equal(salesLookback("1h"), 2 * DAY);
  assert.equal(salesLookback("6h"), 2 * DAY);
  assert.equal(salesLookback("24h"), 2 * DAY);
  assert.equal(salesLookback("7d"), 14 * DAY);
  assert.equal(salesLookback("30d"), 60 * DAY);
});

test("rankings: the sale scan never starts after the lookback and is stable within the hour", () => {
  const start = salesScanStart(NOW + 123, 2 * DAY);
  // Never later than the lookback asks for: a late start would drop sales.
  assert.ok(start <= NOW + 123 - 2 * DAY);
  // Rounded down to the hour, and less than an hour earlier than asked.
  assert.equal(start % HOUR, 0);
  assert.ok(NOW + 123 - 2 * DAY - start < HOUR);
  // Same hour, same start: lets the explorer's block lookup be cached.
  assert.equal(salesScanStart(NOW + 123 + 600, 2 * DAY), salesScanStart(NOW + 123, 2 * DAY));
});
