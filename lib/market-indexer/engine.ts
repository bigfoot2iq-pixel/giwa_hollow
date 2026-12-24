/**
 * One indexer run ("tick"): read new blocks, update the order books, publish
 * the snapshot files and queue point events.
 *
 * Crash safety: a tick changes only memory until its single, atomic
 * store.commit() at the end, which saves the new state together with the block
 * cursor. A tick killed anywhere before that is simply repeated from the old
 * cursor. Files are published before the commit, so a repeated tick writes the
 * same files again; the database ignores point events it already has.
 *
 * Runtime-independent (storage, bucket, network and clock are passed in), so
 * the node tests exercise all of it.
 */
import {
  type PointsIngestEvent,
  BOOK_MIN_INTERVAL_SECONDS,
  MARKET_SNAPSHOT_KEY,
  POINTS_INTERVAL_SECONDS,
  POINTS_SNAPSHOT_KEY,
  SALES_INTERVAL_SECONDS,
  SALES_SNAPSHOT_KEY,
  TICK_SECONDS,
  bookSnapshotKey,
} from "../marketplace/snapshot.ts";
import { decodeLogs, TOPIC, type RpcLog, type Sources } from "./decode.ts";
import { holdOrders, pointsEvents, releaseOrders, type PointsConfig } from "./points.ts";
import { bookBody, marketBody, pointsBody, salesBody } from "./publish.ts";
import { CALLS, decodeListingPage, decodeListingStatus, decodeOfferPage, ethCall, hex, Rpc, type Fetch } from "./rpc.ts";
import {
  SALES_TIERS,
  addListing,
  applyEvents,
  createMeta,
  findCollection,
  foldSales,
  makeListing,
  makeOffer,
  oldestPartition,
  parseBook,
  partitionKey,
  recheckAll,
  removeListing,
  serializeBook,
  STATE_VERSION,
  summarize,
  type Book,
  type Meta,
  type State,
} from "./state.ts";

/** Synchronous key-value storage. commit() applies every change or none; null deletes. */
export interface Store {
  get(key: string): string | undefined;
  /** Entries with from <= key < to, in key order. */
  range(from: string, to: string, limit?: number): [string, string][];
  commit(changes: Map<string, string | null>): void;
}

export interface Bucket {
  put(key: string, value: string, options: { httpMetadata: { contentType: string; cacheControl: string } }): Promise<unknown>;
}

/** The points tables in D1 (lib/db/points.ts). */
export interface PointsStore {
  ingest(events: PointsIngestEvent[]): Promise<unknown>;
  snapshot(): Promise<object>;
}

export interface IndexerConfig extends PointsConfig {
  marketplace: string;
  deployBlock: number;
  rpcUrls: string[];
  explorerUrl?: string;
}

export interface EngineDeps {
  config: IndexerConfig;
  store: Store;
  bucket: Bucket;
  /** Without it no points are collected. */
  points?: PointsStore;
  fetch: Fetch;
  /** Unix seconds. */
  now: () => number;
  warn?: (message: string) => void;
}

/** Blocks behind the head, so nodes that lag slightly do not hide logs. */
const HEAD_LAG = 2;
const MAX_CHUNK = 10_000;
const MIN_CHUNK = 50;
/** Logs aimed for per backfill request, and the most applied in one tick. */
const TARGET_LOGS = 400;
const MAX_LOGS = 1_500;
/** Point events (and so NFT transfers) are only read this far back. GIWA makes one block a second. */
const POINTS_WINDOW_SECONDS = 48 * 3600;
const RECHECK_BATCH = 100;
const RECONCILE_PAGE = 100;
const RECONCILE_INTERVAL_SECONDS = 300;
const STATS_INTERVAL_SECONDS = 60;
/** Listings serialized into book files in one tick. */
const PUBLISH_LISTINGS_PER_TICK = 6_000;
/** R2 gives 1M free writes a month, about 33k a day. */
const DAILY_PUTS = 30_000;
/** The free plan allows 100k written rows a day. */
const DAILY_ROWS = 85_000;
const POINTS_BATCH = 500;
const POINTS_FLUSH_SECONDS = 60;
const MAX_OUTBOX_EVENTS = 200_000;
const TIMEOUT_MS = 10_000;

const MARKET_TOPICS = [
  TOPIC.listed, TOPIC.listingCancelled, TOPIC.offerMade, TOPIC.offerCancelled, TOPIC.sale,
  TOPIC.collectionAdded, TOPIC.collectionUpdated, TOPIC.currencyUpdated,
];
const ALL_TOPICS = [
  ...MARKET_TOPICS, TOPIC.transfer, TOPIC.approval, TOPIC.approvalForAll, TOPIC.tokensPurchased, TOPIC.tokensSold,
];

const outboxKey = (seq: number) => `o:${String(seq).padStart(12, "0")}`;
const bookKey = (address: string) => `c:${address}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Memory extends State {
  books: Map<string, Book>;
}

interface Tick {
  now: number;
  light: boolean;
  changes: Map<string, string | null>;
  /** Books to save. */
  changed: Set<string>;
}

export class Engine {
  private readonly deps: EngineDeps;
  private readonly sources: Sources;
  /** Saved state plus this tick's changes. Dropped whenever a tick fails. */
  private memory: Memory | null = null;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.sources = { marketplace: deps.config.marketplace, swapPool: deps.config.swapPool };
  }

  private load(): Memory {
    if (this.memory) return this.memory;
    const { store, config } = this.deps;
    const saved = store.get("meta");
    let meta = saved ? (JSON.parse(saved) as Meta) : createMeta(config.deployBlock, MAX_CHUNK);
    if (meta.v !== STATE_VERSION) {
      // Replayed point events are recognised by their key, so none count twice.
      const { day, puts, rows } = meta;
      meta = { ...createMeta(config.deployBlock, MAX_CHUNK), day, puts, rows };
      const reset = new Map<string, string | null>(store.range("", "~").map(([key]) => [key, null]));
      store.commit(reset.set("meta", JSON.stringify(meta)));
      this.warn("state version changed, replaying from the deploy block");
    }
    const books = new Map<string, Book>();
    const memory: Memory = {
      meta,
      books,
      book(address) {
        let book = books.get(address);
        if (!book) {
          book = parseBook(store.get(bookKey(address)));
          books.set(address, book);
        }
        return book;
      },
    };
    this.memory = memory;
    return memory;
  }

  private warn(text: string): void {
    this.deps.warn?.(text);
  }

  /**
   * Run once. Returns the seconds to wait before the next run. `light` is set
   * after a run was killed: smaller block range, nothing optional.
   */
  async tick(light = false): Promise<number> {
    try {
      return await this.run(light);
    } catch (error) {
      this.memory = null;
      throw error;
    }
  }

  private async run(light: boolean): Promise<number> {
    const state = this.load();
    const { meta } = state;
    const tick: Tick = { now: this.deps.now(), light, changes: new Map(), changed: new Set() };
    const day = Math.floor(tick.now / 86_400);
    if (meta.day !== day) Object.assign(meta, { day, puts: 0, rows: 0 });

    const { rpc, caughtUp } = await this.readBlocks(state, tick);

    if (caughtUp && !meta.checked) {
      // Transfers before the points window were skipped, so ask about every listing once.
      // Expired orders were kept until now, so every summary is due as well.
      for (const c of meta.collections) {
        recheckAll(state, c.address);
        tick.changed.add(c.address);
      }
      meta.checked = true;
    }
    if (caughtUp && !light) {
      await this.optional("listing check", () => this.recheck(state, tick, rpc));
      if (meta.live) {
        await this.optional("reconcile", () => this.reconcile(state, tick, rpc));
        await this.optional("collection stats", () => this.stats(state, tick, rpc));
      }
    }
    if (caughtUp && meta.held) {
      // A listing missing from the book expired, so it was open to the end.
      const dead = (id: string, address: string) => state.book(address).listings.get(id)?.hidden ?? false;
      this.queuePoints(meta, tick, releaseOrders(meta.held, tick.now, dead));
    }
    const checking = Object.keys(meta.recheck).some((address) => findCollection(meta, address)?.enabled);
    if (caughtUp && !checking) meta.live = true;

    if (meta.live) {
      for (const c of meta.collections) if (c.nextExpiry && c.nextExpiry <= tick.now) tick.changed.add(c.address);
    }
    for (const address of tick.changed) {
      const collection = findCollection(meta, address);
      if (!collection) continue;
      // Old listings look expired only once the replay has reached the present.
      if (caughtUp) summarize(meta, collection, state.book(address), tick.now);
      collection.dirty = true;
    }

    this.fold(state, tick);
    if (meta.live && !light) await this.publish(state, tick);
    if (!light) await this.optional("points", () => this.sendPoints(state, tick));

    for (const address of tick.changed) tick.changes.set(bookKey(address), serializeBook(state.book(address)));
    meta.rows += tick.changes.size + 2; // meta itself and the alarm
    tick.changes.set("meta", JSON.stringify(meta));
    this.deps.store.commit(tick.changes);

    if (light || !caughtUp || !meta.live || meta.ran.market === 0) return 1;
    if (meta.outbox >= POINTS_BATCH && meta.ran.flush === tick.now) return 1;
    return this.overPace(meta.rows, DAILY_ROWS, tick.now) ? 2 * TICK_SECONDS : TICK_SECONDS;
  }

  /** Whether a daily allowance is being used faster than the day passes. */
  private overPace(used: number, allowance: number, now: number): boolean {
    return used > allowance * 0.05 + allowance * 0.95 * ((now % 86_400) / 86_400);
  }

  private async optional(name: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.warn(`${name} failed: ${message(error)}`);
    }
  }

  /* ---- Reading the chain ------------------------------------------------- */

  private async readBlocks(state: Memory, tick: Tick): Promise<{ rpc: Rpc; caughtUp: boolean }> {
    const { config, store } = this.deps;
    const { meta } = state;
    let failure: unknown;
    let applying = false;

    for (const url of config.rpcUrls) {
      const rpc = new Rpc(this.deps.fetch, url);
      try {
        const head = Number(await rpc.call("eth_blockNumber", [])) - HEAD_LAG;
        const from = meta.cursor + 1;
        if (head < from) return { rpc, caughtUp: true };
        const windowStart = head - POINTS_WINDOW_SECONDS;
        const chunk = tick.light ? Math.max(MIN_CHUNK, Math.floor(meta.chunk / 4)) : meta.chunk;
        let to = Math.min(head, from + chunk - 1);
        const recent = from >= windowStart;
        if (!recent) to = Math.min(to, windowStart - 1);

        const logs = await this.fetchLogs(rpc, meta, from, to, recent);
        if (logs.length > MAX_LOGS && to > from) {
          // Too much for one run: remember a smaller range and start over.
          meta.chunk = Math.max(1, Math.floor((to - from + 1) / 3));
          return { rpc, caughtUp: false };
        }
        if (logs.length > TARGET_LOGS) meta.chunk = Math.max(MIN_CHUNK, Math.floor(meta.chunk / 2));
        else if (logs.length < TARGET_LOGS / 3) meta.chunk = Math.min(MAX_CHUNK, meta.chunk * 2);

        await this.addTimestamps(rpc, logs);
        applying = true;
        this.apply(state, tick, logs, recent);
        meta.cursor = to;
        return { rpc, caughtUp: to === head };
      } catch (error) {
        failure = error;
        this.warn(`RPC read failed: ${message(error)}`);
        if (applying) throw error; // Half applied: only a clean reload is safe.
      }
    }

    // Every provider failed. The range may be what they object to.
    this.memory = null;
    const saved = store.get("meta");
    if (saved) {
      const clean = JSON.parse(saved) as Meta;
      if (clean.chunk > MIN_CHUNK) {
        clean.chunk = Math.max(MIN_CHUNK, Math.floor(clean.chunk / 2));
        store.commit(new Map([["meta", JSON.stringify(clean)]]));
      }
    }
    throw failure ?? new Error("No RPC configured");
  }

  private async fetchLogs(rpc: Rpc, meta: Meta, from: number, to: number, recent: boolean): Promise<RpcLog[]> {
    const { config } = this.deps;
    const base = [config.marketplace, ...(recent && config.swapPool ? [config.swapPool] : [])];
    const known = new Set(recent ? meta.collections.map((c) => c.address) : []);
    // ARIWA's own collection earns points even before it is registered.
    if (recent && config.launchpad) known.add(config.launchpad);

    for (;;) {
      const logs = (await rpc.call("eth_getLogs", [
        { address: [...base, ...known], topics: [recent ? ALL_TOPICS : MARKET_TOPICS], fromBlock: hex(from), toBlock: hex(to) },
      ])) as RpcLog[];
      if (!recent) return logs;
      // A collection registered in this very range: read the range again with it.
      let grew = false;
      for (const log of logs) {
        if (log.topics[0] !== TOPIC.collectionAdded || log.address.toLowerCase() !== config.marketplace) continue;
        const address = `0x${log.topics[1].slice(26).toLowerCase()}`;
        if (!known.has(address)) {
          known.add(address);
          grew = true;
        }
      }
      if (!grew) return logs;
    }
  }

  /** The RPC normally includes blockTimestamp; ask for the blocks when it does not. */
  private async addTimestamps(rpc: Rpc, logs: RpcLog[]): Promise<void> {
    const blocks = [...new Set(logs.filter((l) => !l.blockTimestamp).map((l) => l.blockNumber))];
    if (!blocks.length) return;
    const times = new Map<string, string>();
    for (let i = 0; i < blocks.length; i += 100) {
      const part = blocks.slice(i, i + 100);
      const answers = await rpc.batch(part.map((block) => ({ method: "eth_getBlockByNumber", params: [block, false] })));
      part.forEach((block, n) => {
        const timestamp = (answers[n].result as { timestamp?: string } | undefined)?.timestamp;
        if (!timestamp) throw new Error(`No timestamp for block ${block}`);
        times.set(block, timestamp);
      });
    }
    for (const log of logs) log.blockTimestamp ??= times.get(log.blockNumber);
  }

  private apply(state: Memory, tick: Tick, logs: RpcLog[], recent: boolean): void {
    const { config } = this.deps;
    const { meta } = state;
    const events = decodeLogs(logs, this.sources);
    for (const address of applyEvents(state, events, config.marketplace).changed) tick.changed.add(address);

    if (!recent || !this.deps.points) return;
    const since = tick.now - POINTS_WINDOW_SECONDS;
    const floor = (address: string, currency: string) =>
      findCollection(meta, address)?.floors.find((row) => row[3] === currency)?.[4];
    this.queuePoints(meta, tick, [
      ...pointsEvents(events, config, since),
      ...holdOrders((meta.held ??= {}), events, config, since, floor),
    ]);
  }

  private queuePoints(meta: Meta, tick: Tick, points: PointsIngestEvent[]): void {
    if (!points.length) return;
    if (meta.outbox + points.length > MAX_OUTBOX_EVENTS) {
      this.warn(`points queue is full, dropped ${points.length} events`);
      return;
    }
    for (let i = 0; i < points.length; i += POINTS_BATCH) {
      const part = points.slice(i, i + POINTS_BATCH);
      tick.changes.set(outboxKey(++meta.outboxSeq), `${part.length}|${part.map((p) => JSON.stringify(p)).join(",")}`);
    }
    meta.outbox += points.length;
  }

  /* ---- Checks against the contract --------------------------------------- */

  /** Ask the contract about listings whose token or approval changed. */
  private async recheck(state: Memory, tick: Tick, rpc: Rpc): Promise<void> {
    const { meta } = state;
    const picked: [address: string, id: string][] = [];
    for (const [address, ids] of Object.entries(meta.recheck)) {
      if (picked.length >= RECHECK_BATCH) break;
      const collection = findCollection(meta, address);
      // A disabled collection makes everything invalid; ask when it reopens.
      if (!collection?.enabled) continue;
      for (const id of ids.slice(0, RECHECK_BATCH - picked.length)) picked.push([address, id]);
    }
    if (!picked.length) return;

    const [answer] = await rpc.batch([ethCall(this.deps.config.marketplace, CALLS.getListings(picked.map((p) => p[1])), meta.cursor)]);
    if (answer.error || typeof answer.result !== "string") throw new Error(answer.error?.message ?? "no result");
    const status = decodeListingStatus(answer.result, picked.length);

    const done = new Map<string, Set<string>>();
    picked.forEach(([address, id], i) => {
      (done.get(address) ?? done.set(address, new Set()).get(address)!).add(id);
      const book = state.book(address);
      const listing = book.listings.get(id);
      if (!listing) return;
      if (!status[i].active) {
        removeListing(book, id);
        tick.changed.add(address);
        // An owner change is not visible as "inactive": this means an event was missed.
        this.warn(`listing ${id} of ${address} was already closed on-chain`);
        return;
      }
      // While a currency is disallowed "invalid" says nothing about the listing itself.
      if (!meta.currencies[listing.currency] || listing.hidden === !status[i].valid) return;
      listing.hidden = !status[i].valid;
      tick.changed.add(address);
    });
    for (const [address, ids] of done) {
      const left = meta.recheck[address].filter((id) => !ids.has(id));
      if (left.length) meta.recheck[address] = left;
      else delete meta.recheck[address];
    }
  }

  /** Slowly compare every book with the contract and repair differences. */
  private async reconcile(state: Memory, tick: Tick, rpc: Rpc): Promise<void> {
    const { meta } = state;
    if (tick.now - meta.ran.reconcile < RECONCILE_INTERVAL_SECONDS || !meta.collections.length) return;
    meta.ran.reconcile = tick.now;
    const { rotation } = meta;
    const collection = meta.collections[rotation.reconcile % meta.collections.length];
    const { offset } = rotation;
    const { marketplace } = this.deps.config;
    // Move on first: a page that always fails must not block the others.
    rotation.reconcile += 1;
    rotation.offset = 0;
    if (!collection.enabled) return;

    const [listings, offers] = await rpc.batch([
      ethCall(marketplace, CALLS.collectionListings(collection.address, offset, RECONCILE_PAGE), meta.cursor),
      ethCall(marketplace, CALLS.collectionOffers(collection.address, 0, RECONCILE_PAGE), meta.cursor),
    ]);
    if (typeof listings.result !== "string" || typeof offers.result !== "string") throw new Error("no result");
    const book = state.book(collection.address);

    const page = decodeListingPage(listings.result);
    let repaired = 0;
    for (const { row, valid } of page.rows) {
      const known = book.listings.get(row[0]);
      if (row[6] <= tick.now || !meta.currencies[row[3]]) continue;
      if (known && known.hidden === !valid) continue;
      if (known) known.hidden = !valid;
      else addListing(book, makeListing(row, !valid));
      repaired++;
    }

    const offerPage = decodeOfferPage(offers.result);
    const onChain = new Set<string>();
    for (const { row } of offerPage.rows) {
      onChain.add(row[0]);
      if (row[6] <= tick.now || book.offers.get(row[0])?.quantity === row[4]) continue;
      book.offers.set(row[0], makeOffer(row));
      repaired++;
    }
    if (offerPage.total <= RECONCILE_PAGE) {
      for (const id of book.offers.keys()) {
        if (onChain.has(id)) continue;
        book.offers.delete(id);
        repaired++;
      }
    }
    if (repaired) {
      this.warn(`reconcile repaired ${repaired} orders of ${collection.address}`);
      tick.changed.add(collection.address);
    }

    // The other direction: are the listings held here still open?
    const own = [...book.listings.keys()].slice(offset, offset + RECONCILE_PAGE);
    if (own.length) meta.recheck[collection.address] = [...new Set([...(meta.recheck[collection.address] ?? []), ...own])];
    if (offset + RECONCILE_PAGE < Math.max(page.total, book.listings.size)) {
      rotation.reconcile -= 1;
      rotation.offset = offset + RECONCILE_PAGE;
    }
  }

  /** Supply and owner count of one collection at a time. */
  private async stats(state: Memory, tick: Tick, rpc: Rpc): Promise<void> {
    const { meta } = state;
    if (tick.now - meta.ran.stats < STATS_INTERVAL_SECONDS || !meta.collections.length) return;
    meta.ran.stats = tick.now;
    const collection = meta.collections[meta.rotation.stats++ % meta.collections.length];
    const { marketplace, explorerUrl } = this.deps.config;

    const explorer = async (): Promise<{ holders_count?: string; total_supply?: string }> => {
      if (!explorerUrl) return {};
      try {
        const response = await this.deps.fetch(`${explorerUrl}/api/v2/tokens/${collection.address}`, { signal: AbortSignal.timeout(5_000) });
        if (response.ok) return (await response.json()) as { holders_count?: string; total_supply?: string };
        await response.body?.cancel();
      } catch {
        // Keep the previous numbers.
      }
      return {};
    };
    const [[supply, sales], token] = await Promise.all([
      rpc.batch([ethCall(collection.address, CALLS.totalSupply, meta.cursor), ethCall(marketplace, CALLS.salesCount(collection.address), meta.cursor)]),
      explorer(),
    ]);
    if (typeof supply.result === "string" && supply.result.length === 66) collection.supply = Number(supply.result);
    else if (token.total_supply) collection.supply = Number(token.total_supply);
    if (token.holders_count) collection.owners = Number(token.holders_count);
    if (typeof sales.result === "string" && sales.result.length === 66 && Number(sales.result) !== collection.sales) {
      this.warn(`sales of ${collection.address}: indexed ${collection.sales}, contract ${Number(sales.result)}`);
    }
  }

  /* ---- Sales history ----------------------------------------------------- */

  private fold(state: Memory, tick: Tick): void {
    const { meta } = state;
    if (!meta.pendingSales.length) return;
    if (tick.now - meta.ran.sales < SALES_INTERVAL_SECONDS && meta.pendingSales.length < 300) return;
    const { store } = this.deps;
    for (const [key, value] of foldSales(meta.pendingSales, tick.now, (k) => store.get(k))) tick.changes.set(key, value);
    for (const tier of SALES_TIERS) {
      for (const [key] of store.range(`s:${tier.id}:`, partitionKey(tier, oldestPartition(tier, tick.now)))) tick.changes.set(key, null);
    }
    meta.pendingSales = [];
    meta.ran.sales = tick.now;
    meta.salesDirty = true;
  }

  private salesPartitions(tick: Tick): Record<string, string[]> {
    const tiers: Record<string, string[]> = {};
    for (const tier of SALES_TIERS) {
      const oldest = partitionKey(tier, oldestPartition(tier, tick.now));
      const parts = new Map(this.deps.store.range(oldest, `s:${tier.id}:~`));
      for (const [key, value] of tick.changes) {
        if (value !== null && key.startsWith(`s:${tier.id}:`)) parts.set(key, value);
      }
      tiers[tier.id] = [...parts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, text]) => text);
    }
    return tiers;
  }

  /* ---- Publishing -------------------------------------------------------- */

  private async put(meta: Meta, key: string, body: string, maxAge: number): Promise<boolean> {
    try {
      meta.puts += 1;
      await this.deps.bucket.put(key, body, {
        httpMetadata: { contentType: "application/json", cacheControl: `public, max-age=${maxAge}` },
      });
      return true;
    } catch (error) {
      this.warn(`writing ${key} failed: ${message(error)}`);
      return false;
    }
  }

  private async publish(state: Memory, tick: Tick): Promise<void> {
    const { meta } = state;
    const { now } = tick;
    // Over the daily pace only market.json and brand-new books are written.
    const slow = this.overPace(meta.puts, DAILY_PUTS, now);

    let listings = 0;
    const due = meta.collections
      .filter((c) => c.dirty && (c.bookAt === 0 || (!slow && now - c.bookAt >= BOOK_MIN_INTERVAL_SECONDS)))
      .sort((a, b) => a.bookAt - b.bookAt);
    for (const collection of due) {
      if (listings > 0 && listings + collection.listed > PUBLISH_LISTINGS_PER_TICK) break;
      listings += collection.listed;
      const body = bookBody(meta, collection, state.book(collection.address), now);
      if (await this.put(meta, bookSnapshotKey(collection.address), body, 30)) {
        collection.bookAt = now;
        collection.dirty = false;
      }
    }

    if (meta.salesDirty && (!slow || meta.ran.market === 0)) {
      if (await this.put(meta, SALES_SNAPSHOT_KEY, salesBody(meta, this.salesPartitions(tick), now), 60)) meta.salesDirty = false;
    }

    // The first market.json waits for everything it refers to: readers would
    // otherwise get a 404 that the CDN keeps for hours.
    const complete = !meta.salesDirty && meta.collections.every((c) => c.bookAt > 0);
    if ((meta.ran.market > 0 || complete) && (await this.put(meta, MARKET_SNAPSHOT_KEY, marketBody(meta, now), 15))) {
      meta.ran.market = now;
    }
  }

  /* ---- Points ------------------------------------------------------------ */

  private async sendPoints(state: Memory, tick: Tick): Promise<void> {
    const { meta } = state;
    const { points: pointsStore, store } = this.deps;
    if (!pointsStore) return;

    if (meta.outbox > 0 && (meta.outbox >= POINTS_BATCH || tick.now - meta.ran.flush >= POINTS_FLUSH_SECONDS)) {
      // Only committed rows are sent, so an event can never outlive its cursor.
      const batch: string[] = [];
      const keys: string[] = [];
      let events = 0;
      for (const [key, value] of store.range("o:", "o:~", 50)) {
        const bar = value.indexOf("|");
        const count = Number(value.slice(0, bar));
        if (events + count > POINTS_BATCH) break;
        events += count;
        batch.push(value.slice(bar + 1));
        keys.push(key);
      }
      if (keys.length) {
        try {
          await pointsStore.ingest(JSON.parse(`[${batch.join(",")}]`));
          for (const key of keys) tick.changes.set(key, null);
          meta.outbox -= events;
          meta.ran.flush = tick.now;
        } catch (error) {
          // Wait out the normal interval, then send the same rows again. One
          // second in the past, so the caller does not hurry the next run.
          meta.ran.flush = tick.now - 1;
          this.warn(`points not sent, will retry: ${message(error)}`);
        }
      }
    }

    if (!meta.live || tick.now - meta.ran.points < POINTS_INTERVAL_SECONDS) return;
    meta.ran.points = tick.now;
    const body = pointsBody(await pointsStore.snapshot(), tick.now);
    await this.put(meta, POINTS_SNAPSHOT_KEY, body, 120);
  }
}
