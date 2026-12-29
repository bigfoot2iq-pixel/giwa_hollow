import assert from "node:assert/strict";
import test from "node:test";
import { periodStats, salesLookback } from "./rankings.ts";
import { deserializeSales, serializeSales } from "./sales-cache.ts";
import {
  PIN_MAX_MS,
  SnapshotUnavailable,
  activityFromSnapshot,
  createPins,
  createSnapshotClient,
  listingsFromRows,
  mergeLeaderboard,
  offersFromRows,
  parseBookSnapshot,
  parseMarketSnapshot,
  receiptScope,
  salesFromSnapshot,
} from "./snapshot-client.ts";
import {
  MARKET_SNAPSHOT_KEY,
  SNAPSHOT_STALE_SECONDS,
  SNAPSHOT_VERSION,
  bookSnapshotKey,
  type BookSnapshot,
  type ListingRow,
  type MarketSnapshot,
  type SalesSnapshot,
  type SnapshotActivity,
} from "./snapshot.ts";

const ETH = "0x0000000000000000000000000000000000000000";
const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const SELLER = "0x00000000000000000000000000000000000000c3";
const NOW = 1_800_000_000;
const HOUR = 3600;

const row = (id: number, expiry = NOW + HOUR): ListingRow => [String(id), String(id), SELLER, ETH, "1000", NOW - 10, expiry];

const activity: SnapshotActivity = {
  kind: "sale", collection: A, tokenId: "7", from: SELLER, to: B, currency: ETH, price: "5",
  tx: "0xabc", block: 10, logIndex: 2, time: NOW,
};

const marketFile = (over: Partial<MarketSnapshot> = {}): MarketSnapshot => ({
  v: SNAPSHOT_VERSION,
  generatedAt: NOW,
  block: 100,
  collections: [
    {
      address: A, enabled: true, royaltyBps: 0, royaltyReceiver: ETH, addedAt: 1, metadata: "{}",
      listed: 1, floors: [row(1)], bestOffers: [], sales: 3, volume: { [ETH]: "9" },
    },
  ],
  feed: [activity],
  ...over,
});

const bookFile = (listings: ListingRow[]): BookSnapshot => ({
  v: SNAPSHOT_VERSION, generatedAt: NOW, block: 100, collection: A, listings, offers: [], activity: [],
});

/** A client over an in-memory bucket with a hand-driven clock. */
function setup(files: Record<string, unknown>) {
  const state = { files, ms: NOW * 1000, requests: [] as string[] };
  const client = createSnapshotClient({
    baseUrl: "https://media.test/",
    now: () => state.ms,
    random: () => 0,
    fetch: async (url) => {
      const key = url.slice("https://media.test/".length);
      state.requests.push(key);
      return key in state.files ? Response.json(state.files[key]) : new Response("", { status: 404 });
    },
  });
  return { state, client };
}

test("snapshot parsing: accepts the contract and rejects anything else whole", () => {
  assert.equal(parseMarketSnapshot(marketFile()).block, 100);
  assert.throws(() => parseMarketSnapshot({ ...marketFile(), v: 2 }), SnapshotUnavailable);
  assert.throws(() => parseMarketSnapshot("<html>"), SnapshotUnavailable);
  assert.throws(() => parseMarketSnapshot({ ...marketFile(), feed: [{ ...activity, price: "1.5" }] }), SnapshotUnavailable);
  const bad = [...row(1)] as unknown[];
  bad[4] = 1000;
  assert.throws(() => parseBookSnapshot({ ...bookFile([]), listings: [bad] }, A), SnapshotUnavailable);
  assert.throws(() => parseBookSnapshot(bookFile([]), B), /another collection/);
});

test("snapshot client: concurrent readers share one request and a recent answer", async () => {
  const { state, client } = setup({ [MARKET_SNAPSHOT_KEY]: marketFile() });
  await Promise.all([client.market(), client.market()]);
  await client.market();
  assert.equal(state.requests.length, 1);
  state.ms += 30_000;
  await client.market();
  assert.equal(state.requests.length, 2);
});

test("snapshot client: an unchanged file keeps the parsed copy, a changed one replaces it", async () => {
  let ms = NOW * 1000;
  let etag = 'W/"1"';
  let body = marketFile();
  let parsed = 0;
  const client = createSnapshotClient({
    baseUrl: "https://media.test/",
    now: () => ms,
    random: () => 0,
    fetch: async () => {
      const response = Response.json(body, { headers: { etag } });
      const json = response.json.bind(response);
      response.json = () => ((parsed += 1), json());
      return response;
    },
  });
  const first = await client.market();
  ms += 30_000;
  assert.equal(await client.market(), first);
  assert.equal(parsed, 1);
  etag = 'W/"2"';
  body = marketFile({ block: 101 });
  ms += 30_000;
  assert.equal((await client.market()).block, 101);
});

test("snapshot rows: one array per file until a row expires", () => {
  const list = [row(1), row(2, NOW + 2 * HOUR)];
  const first = listingsFromRows(A, list, NOW);
  assert.equal(listingsFromRows(A, list, NOW + 60), first);
  assert.deepEqual(listingsFromRows(A, list, NOW + HOUR).map((l) => l.id), [2n]);
  assert.equal(listingsFromRows(B, list, NOW)[0].collection, B);
});

test("snapshot client: a stopped indexer sends readers to the chain, a live one brings them back", async () => {
  const { state, client } = setup({ [MARKET_SNAPSHOT_KEY]: marketFile() });
  await client.market();
  state.ms += SNAPSHOT_STALE_SECONDS * 1000;
  await client.market();
  assert.equal(client.isDegraded(), false);
  state.ms += 20_000;
  await assert.rejects(client.market(), SnapshotUnavailable);
  assert.equal(client.isDegraded(), true);

  state.files[MARKET_SNAPSHOT_KEY] = marketFile({ generatedAt: state.ms / 1000 });
  state.ms += 20_000;
  await client.market();
  assert.equal(client.isDegraded(), false);
});

test("snapshot client: a moving heartbeat is trusted over the visitor's wrong clock", async () => {
  const { state, client } = setup({ [MARKET_SNAPSHOT_KEY]: marketFile({ generatedAt: NOW - HOUR }) });
  await assert.rejects(client.market(), SnapshotUnavailable);
  state.files[MARKET_SNAPSHOT_KEY] = marketFile({ generatedAt: NOW - HOUR + 30 });
  state.ms += 30_000;
  await client.market();
});

test("snapshot client: failures back off, and a brief one keeps the last good copy", async () => {
  const missing = setup({});
  await assert.rejects(missing.client.market(), SnapshotUnavailable);
  await assert.rejects(missing.client.market(), SnapshotUnavailable);
  assert.equal(missing.state.requests.length, 1);
  missing.state.ms += 60_000;
  await assert.rejects(missing.client.market(), SnapshotUnavailable);
  assert.equal(missing.state.requests.length, 2);

  const { state, client } = setup({ [MARKET_SNAPSHOT_KEY]: marketFile() });
  await client.market();
  state.files = {};
  state.ms += 20_000;
  assert.equal((await client.market()).block, 100);
});

test("snapshot client: a book is only requested once market.json lists it", async () => {
  const many = Array.from({ length: 6_000 }, (_, i) => row(i + 1));
  const { state, client } = setup({ [MARKET_SNAPSHOT_KEY]: marketFile(), [bookSnapshotKey(A)]: bookFile(many) });
  await assert.rejects(client.book(B), SnapshotUnavailable);
  assert.deepEqual(state.requests, [MARKET_SNAPSHOT_KEY]);
  const book = await client.book(A.toUpperCase().replace("0X", "0x"));
  assert.equal(listingsFromRows(A, book.listings, NOW).length, 6_000);
});

test("snapshot rows: expired orders are dropped on read", () => {
  assert.deepEqual(listingsFromRows(A, [row(1), row(2, NOW), row(3, NOW - 1)], NOW).map((l) => l.id), [1n]);
  const offers = offersFromRows(A, [["4", B, ETH, "7", 2, NOW, NOW + 1], ["5", B, ETH, "9", 1, NOW, NOW]], NOW);
  assert.deepEqual(offers.map((o) => [o.id, o.price, o.quantity, o.valid]), [[4n, 7n, 2, true]]);
  const [item] = activityFromSnapshot([activity]);
  assert.equal(item.key, "0xabc:2");
  assert.equal(item.tokenId, 7n);
});

test("snapshot sales: buckets rank like the sales they hold, counted once", () => {
  // On a 900 s boundary, so the bucket starts below are exact.
  const end = Math.floor(NOW / 900) * 900;
  const m2At = end - 600;
  const older = end - 3 * HOUR;
  const sales: SalesSnapshot = {
    v: SNAPSHOT_VERSION, generatedAt: end, block: 1,
    tiers: {
      m2: [[m2At, A, ETH, "30", 3]],
      // The same three sales are in the 15-minute tier too.
      m15: [[end - 900, A, ETH, "30", 3], [older, A, ETH, "5", 1], [end - 30 * HOUR, A, ETH, "8", 2]],
      h1: [[Math.floor((end - 3 * 24 * HOUR) / HOUR) * HOUR, B, ETH, "100", 10]],
      d1: [[Math.floor((end - 90 * 24 * HOUR) / 86_400) * 86_400, B, ETH, "200", 20]],
    },
  };
  const eth = (price: bigint) => price;
  const stats = (period: "1h" | "6h" | "24h" | "7d" | "all") =>
    periodStats(
      salesFromSnapshot(sales, salesLookback(period)).map((s) => ({
        collection: s.collection, timestamp: s.timestamp, price: s.price!, currency: s.currency!, count: s.count,
      })),
      period, end, eth,
    );

  const hour = stats("1h").get(A)!;
  assert.deepEqual([hour.sales, hour.volume], [3, 30n]);
  assert.equal(hour.trend.reduce((a, b) => a + b, 0n), 30n);
  const sixHours = stats("6h").get(A)!;
  assert.deepEqual([sixHours.sales, sixHours.volume], [4, 35n]);
  const day = stats("24h").get(A)!;
  assert.deepEqual([day.sales, day.volume, day.previousVolume], [4, 35n, 8n]);
  assert.equal(stats("7d").get(B)!.sales, 10);
  assert.equal(stats("all").get(B)!.sales, 20);
});

test("snapshot sales: the filling bucket is not dated after a UI clock up to a minute old", () => {
  const start = Math.floor(NOW / HOUR) * HOUR;
  const sales: SalesSnapshot = {
    v: SNAPSHOT_VERSION, generatedAt: start + 300, block: 1,
    tiers: { m2: [], m15: [], h1: [[start, A, ETH, "1", 1]], d1: [] },
  };
  const [sale] = salesFromSnapshot(sales, 14 * 24 * HOUR);
  assert.ok(sale.timestamp <= start + 300 - 60 && sale.timestamp >= start);
});

test("sales cache: keeps how many sales a bucket holds", () => {
  const sales: SalesSnapshot = {
    v: SNAPSHOT_VERSION, generatedAt: NOW, block: 1,
    tiers: { m2: [], m15: [], h1: [], d1: [[0, A, ETH, "12", 4]] },
  };
  const [sale] = deserializeSales(serializeSales(salesFromSnapshot(sales, null)));
  assert.deepEqual([sale.price, sale.count], [12n, 4]);
});

test("read your own writes: touched data stays on the chain until the snapshot catches up", () => {
  let ms = 0;
  const store = new Map<string, string>();
  const storage = () => ({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  const pins = createPins(() => ms, storage);
  assert.equal(pins.needsDirect(1), false);

  pins.add(200, [A.toUpperCase()]);
  assert.equal(pins.needsDirect(199, A), true);
  assert.equal(pins.needsDirect(199), true);
  assert.equal(pins.needsDirect(199, B), false);
  assert.equal(pins.needsDirect(200, A), false);
  // A reload keeps it.
  assert.equal(createPins(() => ms, storage).needsDirect(199, A), true);
  // A book that never changes again must not pin the page forever.
  ms = PIN_MAX_MS;
  assert.equal(pins.needsDirect(199, A), false);
});

test("receipt scope: finds emitters and indexed addresses, not ids", () => {
  const topic = (address: string) => `0x${"0".repeat(24)}${address.slice(2)}`;
  assert.deepEqual(
    receiptScope([{ address: B, topics: [`0x${"1".repeat(64)}`, topic(A), `0x${"f".repeat(64)}`] }]).sort(),
    [A, B].sort(),
  );
});

test("leaderboard: a page read later neither repeats nor loses a wallet", () => {
  const entry = (rank: number, wallet: string, points: number) => ({ rank, wallet, points });
  const merged = mergeLeaderboard([
    [entry(1, "0xa", 50), entry(2, "0xb", 40), entry(3, "0xc", 30)],
    // Read later with an overlap: d passed c.
    [entry(3, "0xd", 35), entry(4, "0xC", 30), entry(5, "0xe", 10)],
  ]);
  assert.deepEqual(merged.map((r) => [r.rank, r.wallet]), [[1, "0xa"], [2, "0xb"], [3, "0xd"], [4, "0xC"], [5, "0xe"]]);
});
