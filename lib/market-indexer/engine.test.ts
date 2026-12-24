import assert from "node:assert/strict";
import { test } from "node:test";
import { MARKET_SNAPSHOT_KEY, SALES_SNAPSHOT_KEY, bookSnapshotKey, type BookSnapshot, type MarketSnapshot, type PointsIngestEvent, type SalesSnapshot } from "../marketplace/snapshot.ts";
import { TOPIC, type RpcLog } from "./decode.ts";
import { Engine, type Store } from "./engine.ts";
import { Rpc } from "./rpc.ts";
import { readConfig } from "./durable-object.ts";
import { parseBook, serializeBook, type Meta } from "./state.ts";
import { memoryStore } from "./testing.ts";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const w = (v: string | number | bigint) => BigInt(v).toString(16).padStart(64, "0");
const t = (v: string | number | bigint) => `0x${w(v)}`;
const MARKET = addr(0xaaaa);
const POOL = addr(0xbbbb);
const TOKEN = addr(0xcccc);
const NFT = addr(0x1111);
const ETH = addr(0);
const [ALICE, BOB, CAROL] = [addr(0xa1), addr(0xb0b), addr(0xca)];
const ANY = (1n << 256n) - 1n;
const DEPLOY = 1_000;
const T0 = 1_800_000_000;

/** A chain with one block per second, a contract that answers getListings, and a database. */
function world() {
  let head = DEPLOY;
  let txs = 0;
  const logs: RpcLog[] = [];
  const invalid = new Set<string>();
  const closed = new Set<string>();
  const files = new Map<string, string>();
  const sent: PointsIngestEvent[][] = [];
  const warnings: string[] = [];
  const flags = { rpcDown: false, databaseDown: false, putFails: false, commitFails: false };
  const store = memoryStore();
  const guarded: Store = {
    get: store.get,
    range: store.range,
    commit(changes) {
      if (flags.commitFails) throw new Error("killed");
      store.commit(changes);
    },
  };

  const answer = (method: string, params: unknown[]): unknown => {
    if (method === "eth_blockNumber") return `0x${(head + 2).toString(16)}`;
    if (method === "eth_getLogs") {
      const q = params[0] as { address: string[]; topics: string[][]; fromBlock: string; toBlock: string };
      return logs.filter(
        (l) => q.address.includes(l.address) && q.topics[0].includes(l.topics[0]) && Number(l.blockNumber) >= Number(q.fromBlock) && Number(l.blockNumber) <= Number(q.toBlock),
      );
    }
    const { data } = params[0] as { data: string };
    const args = data.slice(10);
    if (data.startsWith("0x0373c0bf")) {
      const n = Number(`0x${args.slice(64, 128)}`);
      const ids = Array.from({ length: n }, (_, i) => BigInt(`0x${args.slice(128 + i * 64, 192 + i * 64)}`).toString());
      const items = ids.map((id) => [0, 0, closed.has(id) ? 0 : 1, 0, 0, 0, 0, 0].map(w).join("")).join("");
      const valid = ids.map((id) => w(invalid.has(id) || closed.has(id) ? 0 : 1)).join("");
      return `0x${w(64)}${w(64 + 32 + n * 256)}${w(n)}${items}${w(n)}${valid}`;
    }
    throw new Error("not simulated"); // Reconcile and stats are optional.
  };

  const make = () =>
    new Engine({
      config: { marketplace: MARKET, deployBlock: DEPLOY, swapPool: POOL, ariwaToken: TOKEN, launchpad: NFT, rpcUrls: ["https://rpc"] },
      store: guarded,
      bucket: {
        async put(key, body) {
          if (flags.putFails) throw new Error("R2 down");
          files.set(key, body);
        },
      },
      points: {
        async ingest(events) {
          if (flags.databaseDown) throw new Error("down");
          sent.push(events);
        },
        async snapshot() {
          if (flags.databaseDown) throw new Error("down");
          return { scopes: [], rules: [], leaderboard: [], total: 0 };
        },
      },
      now: () => T0 + head,
      warn: (m) => warnings.push(m),
      async fetch(url, init) {
        const body = JSON.parse(String(init!.body));
        if (flags.rpcDown) return new Response("", { status: 429 });
        const one = (c: { id: number; method: string; params: unknown[] }) => {
          try {
            return { id: c.id, result: answer(c.method, c.params) };
          } catch (error) {
            return { id: c.id, error: { message: String(error) } };
          }
        };
        return Response.json(Array.isArray(body) ? body.map(one) : one(body));
      },
    });

  let engine = make();
  const emit = (address: string, topics: string[], data = "0x", sameTx = false) => {
    if (!sameTx) {
      head++;
      txs++;
    }
    logs.push({ address, topics, data, blockNumber: `0x${head.toString(16)}`, blockTimestamp: `0x${(T0 + head).toString(16)}`, logIndex: `0x${logs.length.toString(16)}`, transactionHash: t(txs) });
  };
  const words = (...v: (string | number | bigint)[]) => `0x${v.map(w).join("")}`;

  const w0 = {
    files, sent, warnings, flags, store, invalid, closed, logs,
    restart: () => void (engine = make()),
    pass: (seconds: number) => void (head += seconds),
    now: () => T0 + head,
    tick: (light?: boolean) => engine.tick(light),
    /** Run until idle, then once more after the book interval. */
    async settle() {
      for (let i = 0; i < 60 && (await engine.tick()) === 1; i++) head++;
      head += 61;
      await engine.tick();
    },
    addCollection: (c = NFT) => emit(MARKET, [TOPIC.collectionAdded, t(c)], `0x${w(500)}${w(ALICE)}${w(96)}${w(2)}${"7b7d".padEnd(64, "0")}`),
    currency: (c: string, on: boolean) => emit(MARKET, [TOPIC.currencyUpdated, t(c)], words(on ? 1 : 0)),
    list: (id: number, token: number, price: number | bigint, seller = ALICE, expiry = T0 + 10_000_000) =>
      emit(MARKET, [TOPIC.listed, t(NFT), t(token), t(id)], words(seller, ETH, price, expiry)),
    unlist: (id: number, token: number, seller = ALICE) => emit(MARKET, [TOPIC.listingCancelled, t(NFT), t(token), t(id)], words(seller)),
    offer: (id: number, token: bigint, price: number, quantity = 1, expiry = T0 + 10_000_000) =>
      emit(MARKET, [TOPIC.offerMade, t(NFT), t(token), t(id)], words(BOB, ETH, price, quantity, expiry)),
    cancelOffer: (id: number, token: bigint) => emit(MARKET, [TOPIC.offerCancelled, t(NFT), t(token), t(id)], words(BOB)),
    transfer: (from: string, to: string, token: number) => emit(NFT, [TOPIC.transfer, t(from), t(to), t(token)]),
    sale(token: number, price: number, listing: number, offer: number, seller = ALICE, buyer = BOB) {
      emit(NFT, [TOPIC.transfer, t(seller), t(buyer), t(token)]);
      emit(MARKET, [TOPIC.sale, t(NFT), t(token), t(buyer)], words(seller, ETH, price, listing, offer), true);
    },
    swap: (wallet: string) => emit(POOL, [TOPIC.tokensPurchased, t(wallet)], words(1, 1)),
    market: () => JSON.parse(files.get(MARKET_SNAPSHOT_KEY)!) as MarketSnapshot,
    book: () => JSON.parse(files.get(bookSnapshotKey(NFT))!) as BookSnapshot,
    sales: () => JSON.parse(files.get(SALES_SNAPSHOT_KEY)!) as SalesSnapshot,
    meta: () => JSON.parse(store.get("meta")!) as Meta,
  };
  w0.currency(ETH, true);
  w0.addCollection();
  return w0;
}

const ids = (b: BookSnapshot) => b.listings.map((l) => l[0]).sort();

test("indexer: relisting, sales and cancels leave the right book and totals", async () => {
  const w = world();
  w.list(1, 7, 500);
  w.unlist(1, 7); // The contract cancels the old listing before a relist.
  w.list(2, 7, 300);
  w.list(3, 8, 90n * 10n ** 18n);
  w.list(4, 9, 400);
  w.sale(9, 400, 4, 0);
  await w.settle();

  assert.deepEqual(ids(w.book()), ["2", "3"]);
  const [c] = w.market().collections;
  assert.equal(c.listed, 2);
  assert.equal(c.floors[0][4], "300");
  assert.equal(c.sales, 1);
  assert.deepEqual(c.volume, { [ETH]: "400" });
  assert.equal(c.metadata, "{}");
  assert.equal(w.book().activity[0].kind, "sale");
  for (const tier of Object.values(w.sales().tiers)) assert.deepEqual(tier.map((b) => [b[3], b[4]]), [["400", 1]]);
});

test("indexer: offer churn does not push sales and listings out of the activity", async () => {
  const w = world();
  w.list(1, 7, 500);
  w.list(2, 8, 400);
  w.sale(8, 400, 2, 0);
  await w.settle();
  for (let i = 0; i < 80; i++) w.offer(100 + i, 7n, 1);
  await w.settle();
  const kinds = w.book().activity.map((a) => a.kind);
  assert.equal(kinds.filter((k) => k === "offer").length, 30);
  assert.deepEqual(kinds.slice(-3), ["sale", "listing", "listing"]);
  assert.equal(w.book().activity[0].offerId, "179");
});

test("indexer: a collection offer is used up one fill at a time", async () => {
  const w = world();
  w.offer(1, ANY, 50, 2);
  w.offer(2, 7n, 60); // Item offers are not in the book.
  await w.settle();
  assert.deepEqual(w.book().offers.map((o) => [o[0], o[4]]), [["1", 2]]);
  w.sale(7, 50, 0, 1);
  await w.settle();
  assert.deepEqual(w.book().offers.map((o) => [o[0], o[4]]), [["1", 1]]);
  w.sale(8, 50, 0, 1);
  await w.settle();
  assert.deepEqual(w.book().offers, []);
  assert.deepEqual(w.market().collections[0].bestOffers, []);
});

test("indexer: orders disappear at their expiry without any event", async () => {
  const w = world();
  w.list(1, 7, 500, ALICE, w.now() + 1_000);
  w.list(2, 8, 900);
  await w.settle();
  assert.deepEqual(ids(w.book()), ["1", "2"]);
  w.pass(1_000);
  await w.settle();
  assert.deepEqual(ids(w.book()), ["2"]);
  assert.equal(w.market().collections[0].floors[0][4], "900");
});

test("indexer: a moved token hides its listing until the contract accepts it again", async () => {
  const w = world();
  w.list(1, 7, 500);
  await w.settle();
  w.invalid.add("1");
  w.transfer(ALICE, CAROL, 7);
  await w.settle();
  assert.deepEqual(ids(w.book()), []);
  assert.equal(w.market().collections[0].listed, 0);
  w.invalid.clear();
  w.transfer(CAROL, ALICE, 7);
  await w.settle();
  assert.deepEqual(ids(w.book()), ["1"]);
});

test("indexer: a run killed before its commit neither loses nor repeats anything", async () => {
  const w = world();
  w.list(1, 7, 500);
  await w.settle();
  w.sale(7, 500, 1, 0);
  w.pass(61);
  w.flags.commitFails = true;
  await assert.rejects(w.tick(), /killed/);
  await assert.rejects(w.tick(true), /killed/);
  w.flags.commitFails = false;
  w.restart();
  await w.settle();
  const [c] = w.market().collections;
  assert.equal(c.sales, 1);
  assert.equal(c.volume[ETH], "500");
  assert.equal(w.sales().tiers.d1[0][4], 1);
  // Delivery is at least once; the database drops repeated keys.
  const keys = w.sent.flat().map((e) => e.event_key);
  assert.equal(new Set(keys.filter((k) => k.endsWith(":sale"))).size, 1);
});

test("indexer: restarting between every run gives the same result", async () => {
  const run = async (restart: boolean) => {
    const w = world();
    for (let i = 1; i <= 40; i++) {
      w.list(i, i % 9, 1_000 + i);
      if (i % 5 === 0) w.sale(i % 9, 1_000 + i, i, 0);
      if (i % 7 === 0) {
        if (restart) w.restart();
        await w.tick();
      }
    }
    await w.settle();
    const [c] = w.market().collections;
    return [ids(w.book()), c.sales, c.volume, w.sales().tiers.d1];
  };
  assert.deepEqual(await run(true), await run(false));
});

test("indexer: outages of the RPC, R2 and the database heal by themselves", async () => {
  const w = world();
  await w.settle();
  w.list(1, 7, 500);
  w.swap(CAROL);
  w.flags.rpcDown = true;
  await assert.rejects(w.tick());
  w.flags.rpcDown = false;
  w.flags.putFails = true;
  w.flags.databaseDown = true;
  await w.settle();
  assert.ok(w.meta().outbox > 0);
  assert.equal(w.market().collections[0].listed, 0);
  w.flags.putFails = false;
  w.flags.databaseDown = false;
  await w.settle();
  await w.settle();
  assert.deepEqual(ids(w.book()), ["1"]);
  assert.equal(w.meta().outbox, 0);
  assert.equal(w.sent.flat().filter((e) => e.activity === "token_buy").length, 1);
});

test("indexer: state saved by an older version is rebuilt from the chain", async () => {
  const w = world();
  w.addCollection();
  w.currency(ETH, true);
  w.list(1, 11, 100);
  w.list(2, 12, 200);
  await w.settle();
  const good = w.book();
  // What a provider that hid some logs left behind.
  const meta = JSON.parse(w.store.get("meta")!);
  w.store.data.set("meta", JSON.stringify({ ...meta, v: 1 }));
  w.store.data.set(`c:${NFT}`, "");
  w.restart();
  await w.settle();
  assert.deepEqual(w.book().listings, good.listings);
  assert.equal(JSON.parse(w.store.get("meta")!).v, meta.v);
});

test("config: the provider that hides logs is never used", () => {
  const config = readConfig({
    INDEXER_MARKETPLACE_ADDRESS: MARKET, INDEXER_DEPLOY_BLOCK: "1000",
    RPC_URL: "https://giwa-sepolia-testnet.api.pocket.network/",
  } as unknown as Parameters<typeof readConfig>[0]);
  assert.ok(config && config.rpcUrls.length >= 2);
  assert.ok(config.rpcUrls.every((url) => !url.includes("pocket")));
});

test("rpc: a rate-limited request is repeated, then given up", async () => {
  let calls = 0;
  const limited = (times: number) =>
    new Rpc(async () => (++calls <= times ? new Response("", { status: 429 }) : Response.json({ id: 0, result: "0x1" })), "https://rpc");
  assert.equal(await limited(1).call("eth_blockNumber", []), "0x1");
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(limited(9).call("eth_blockNumber", []), /RPC 429/);
  assert.equal(calls, 3);
});

test("indexer: market.json never names a book file that does not exist", async () => {
  const w = world();
  w.flags.putFails = true;
  await w.settle();
  assert.equal(w.files.size, 0);
  w.flags.putFails = false;
  await w.settle();
  for (const c of w.market().collections) assert.ok(w.files.has(bookSnapshotKey(c.address)));
});

test("indexer: points go to the right wallets, and a sale is not also a transfer", async () => {
  const w = world();
  w.transfer(ETH, CAROL, 1);
  w.transfer(CAROL, ALICE, 1);
  w.list(1, 1, 500);
  w.sale(1, 500, 1, 0);
  w.offer(1, ANY, 5);
  w.offer(2, 4n, 5);
  w.swap(CAROL);
  await w.settle();
  await w.settle();
  // Open orders have not earned anything yet; the sold listing has.
  assert.ok(!w.sent.flat().some((e) => e.activity.endsWith("offer")));
  w.pass(3_600);
  await w.settle();
  await w.settle();
  assert.deepEqual(
    w.sent.flat().map((e) => [e.activity, e.wallet, e.scope, e.collection]),
    [
      ["mint", CAROL, "ariwa", NFT], ["transfer", CAROL, "ariwa", NFT],
      ["sale", BOB, "ariwa", NFT], ["sell", ALICE, "ariwa", NFT], ["token_buy", CAROL, "ariwa", TOKEN],
      ["listing", ALICE, "ariwa", NFT], ["collection_offer", BOB, "ariwa", NFT], ["offer", BOB, "ariwa", NFT],
    ],
  );
});

const earnedBy = (w: ReturnType<typeof world>, activity: string) => w.sent.flat().filter((e) => e.activity === activity);

test("points: an order cancelled within the hour earns nothing, a later cancel keeps the points", async () => {
  const w = world();
  w.offer(1, 7n, 50);
  w.cancelOffer(1, 7n);
  w.list(1, 8, 500);
  w.unlist(1, 8);
  w.offer(2, 9n, 60);
  const made = w.now();
  w.pass(3_700);
  w.cancelOffer(2, 9n); // Before any run could release it.
  await w.settle();
  await w.settle();
  assert.equal(earnedBy(w, "listing").length, 0);
  assert.deepEqual(earnedBy(w, "offer").map((e) => e.timestamp), [made + 3_600]);
  assert.deepEqual(w.meta().held, {});
});

test("points: a filled order earns at once, and only once", async () => {
  const w = world();
  w.offer(1, ANY, 50, 2);
  w.sale(7, 50, 0, 1);
  await w.settle();
  w.sale(8, 50, 0, 1);
  w.pass(4_000);
  await w.settle();
  await w.settle();
  assert.equal(earnedBy(w, "collection_offer").length, 1);
});

test("points: held orders survive a restart", async () => {
  const w = world();
  w.list(1, 7, 500);
  await w.settle();
  assert.equal(earnedBy(w, "listing").length, 0);
  w.restart();
  w.pass(3_600);
  await w.settle();
  await w.settle();
  assert.equal(earnedBy(w, "listing").length, 1);
});

test("points: tiny offers, short orders and unbuyable listings earn nothing", async () => {
  const w = world();
  w.list(1, 7, 1_000);
  await w.settle();
  w.offer(1, 7n, 99); // Below 10% of the floor.
  w.offer(2, 7n, 100);
  w.offer(3, 7n, 500, 1, w.now() + 600);
  w.list(2, 8, 5_000);
  w.invalid.add("2");
  w.transfer(ALICE, CAROL, 8);
  w.pass(3_700);
  await w.settle();
  await w.settle();
  await w.settle();
  assert.equal(earnedBy(w, "offer").length, 1);
  assert.deepEqual(earnedBy(w, "listing").map((e) => e.token_id), ["7"]);
});

test("indexer: a disallowed currency hides its orders and allowing it brings them back", async () => {
  const w = world();
  w.list(1, 7, 500);
  await w.settle();
  w.currency(ETH, false);
  await w.settle();
  assert.deepEqual(ids(w.book()), []);
  w.currency(ETH, true);
  await w.settle();
  assert.deepEqual(ids(w.book()), ["1"]);
});

test("book text: survives a round trip with any section empty", () => {
  const listing = '["1","7","0xa","0x0","5",1,99]';
  const offer = '["1","0xb","0x0","5",2,1,99]';
  for (const l of ["", listing, `${listing}\n!["2","8","0xa","0x0","5",1,99]`]) {
    for (const o of ["", offer]) for (const a of ["", '{"kind":"sale"}']) {
      const text = [l, o, a].join("\n\n");
      assert.equal(serializeBook(parseBook(text)), text);
    }
  }
});
