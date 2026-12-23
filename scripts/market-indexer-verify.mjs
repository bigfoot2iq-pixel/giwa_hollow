/**
 * Replays the whole marketplace history through the indexer engine (read-only,
 * in memory) and compares the result with the contract's own views at the
 * same block. Nothing is written anywhere; Supabase calls are intercepted.
 *
 *   node --experimental-strip-types scripts/market-indexer-verify.mjs [rpc-url]
 */
import { readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi } from "viem";
import { Engine } from "../lib/market-indexer/engine.ts";
import { readConfig } from "../lib/market-indexer/durable-object.ts";
import { memoryStore } from "../lib/market-indexer/testing.ts";
import { parseBook } from "../lib/market-indexer/state.ts";

const wrangler = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const env = Object.fromEntries([...wrangler.matchAll(/"(INDEXER_\w+)": "([^"]+)"/g)].map((m) => [m[1], m[2]]));
const config = {
  ...readConfig({ ...env, SUPABASE_SERVICE_ROLE_KEY: "none" }),
  supabaseUrl: "https://supabase.invalid",
};
const rpcUrl = process.argv[2] ?? config.rpcUrls[0];
config.rpcUrls = [rpcUrl];

const store = memoryStore();
const files = new Map();
const points = [];
const warnings = [];
let requests = 0;
let mostRequests = 0;
const engine = new Engine({
  config,
  store,
  bucket: { put: async (key, body) => void files.set(key, body) },
  fetch: async (url, init) => {
    requests++;
    if (!url.startsWith(config.supabaseUrl)) return fetch(url, init);
    if (url.endsWith("_ingest")) {
      points.push(...JSON.parse(init.body).events);
      return Response.json(0);
    }
    return Response.json({ scopes: [], rules: [], leaderboard: [], total: 0 });
  },
  now: () => Math.floor(Date.now() / 1000),
  warn: (text) => warnings.push(text),
});

const started = Date.now();
let ticks = 0;
let failures = 0;
const load = () => JSON.parse(store.get("meta") ?? "{}");
for (;;) {
  requests = 0;
  try {
    const delay = await engine.tick();
    ticks++;
    if (delay > 1) break;
  } catch (error) {
    if (++failures > 30) throw error;
    console.log("run failed, retrying:", error.message);
    await new Promise((r) => setTimeout(r, 3_000));
  }
  mostRequests = Math.max(mostRequests, requests);
  if (ticks % 50 === 0) console.log(`run ${ticks}: block ${load().cursor}, chunk ${load().chunk}`);
}
const meta = load();
console.log(`caught up at block ${meta.cursor}: ${ticks} runs, ${failures} failed, ${((Date.now() - started) / 1000).toFixed(0)}s, at most ${mostRequests} requests per run`);

// ---- Compare ----
const abi = parseAbi([
  "struct C { bool exists; bool enabled; uint16 royaltyBps; address royaltyReceiver; uint64 addedAt; string metadata; }",
  "struct L { address seller; uint64 expiry; bool active; address collection; uint64 createdAt; address currency; uint256 tokenId; uint256 price; }",
  "struct O { address bidder; uint64 expiry; bool active; bool isCollectionOffer; address collection; uint32 quantity; uint64 createdAt; address currency; uint256 tokenId; uint256 price; }",
  "function getCollections() view returns (address[], C[])",
  "function getCurrencies() view returns (address[])",
  "function salesCount(address) view returns (uint256)",
  "function volume(address, address) view returns (uint256)",
  "function getCollectionListings(address, uint256, uint256) view returns (uint256[], L[], bool[], uint256)",
  "function getCollectionOffers(address, uint256, uint256) view returns (uint256[], O[], bool[], uint256)",
]);
const client = createPublicClient({ transport: http(rpcUrl) });
const read = (functionName, args = []) =>
  client.readContract({ address: config.marketplace, abi, functionName, args, blockNumber: BigInt(meta.cursor) });
const block = await client.getBlock({ blockNumber: BigInt(meta.cursor) });
let mismatches = 0;
const check = (name, actual, expected) => {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return;
  mismatches++;
  if (mismatches <= 20) console.log(`MISMATCH ${name}: indexed ${JSON.stringify(actual)}, contract ${JSON.stringify(expected)}`);
};

const [addresses, collections] = await read("getCollections");
const currencies = (await read("getCurrencies")).map((c) => c.toLowerCase());
check("collection order", meta.collections.map((c) => c.address), addresses.map((a) => a.toLowerCase()));
check("currencies", Object.keys(meta.currencies).filter((c) => meta.currencies[c]).sort(), [...currencies].sort());

for (const [i, address] of addresses.entries()) {
  const c = meta.collections[i];
  const raw = collections[i];
  check(`${address} registry`, [c.enabled, c.royaltyBps, c.royaltyReceiver, c.addedAt, c.metadata], [raw.enabled, raw.royaltyBps, raw.royaltyReceiver.toLowerCase(), Number(raw.addedAt), raw.metadata]);
  check(`${address} sales`, c.sales, Number(await read("salesCount", [address])));
  for (const currency of currencies) check(`${address} volume ${currency}`, c.volume[currency] ?? "0", String(await read("volume", [address, currency])));

  const book = parseBook(store.get(`c:${c.address}`));
  // The engine drops orders at wall-clock expiry, a few seconds after the block's.
  const alive = Number(block.timestamp) + 120;
  const listings = new Map();
  for (let offset = 0n; ; offset += 500n) {
    const [ids, rows, valid, total] = await read("getCollectionListings", [address, offset, 500n]);
    ids.forEach((id, n) => {
      if (valid[n] && rows[n].expiry > alive) listings.set(String(id), rows[n]);
    });
    if (offset + 500n >= total) break;
  }
  const mine = [...book.listings.values()].filter((l) => !l.hidden && l.expiry > alive);
  check(`${address} listing ids`, mine.map((l) => l.id).sort(), [...listings.keys()].sort());
  for (const l of mine) {
    const r = listings.get(l.id);
    if (r) check(`listing ${l.id}`, JSON.parse(l.line), [l.id, String(r.tokenId), r.seller.toLowerCase(), r.currency.toLowerCase(), String(r.price), Number(r.createdAt), Number(r.expiry)]);
  }

  const [ids, rows, valid] = await read("getCollectionOffers", [address, 0n, 1000n]);
  const offers = ids
    .map((id, n) => [String(id), rows[n].bidder.toLowerCase(), rows[n].currency.toLowerCase(), String(rows[n].price), rows[n].quantity, Number(rows[n].createdAt), Number(rows[n].expiry), valid[n]])
    .filter((o) => o[7] && o[6] > alive)
    .map((o) => o.slice(0, 7));
  const byId = (a, b) => Number(a[0]) - Number(b[0]);
  check(`${address} offers`, [...book.offers.values()].filter((o) => o.expiry > alive).map((o) => JSON.parse(o.line)).sort(byId), offers.sort(byId));

  const file = JSON.parse(files.get(`market/v1/book/${c.address}.json`));
  console.log(`${address}: ${mine.length} listings (${[...book.listings.values()].filter((l) => l.hidden).length} hidden), ${offers.length} offers, ${c.sales} sales, file ${files.get(`market/v1/book/${c.address}.json`).length} B with ${file.listings.length} listings`);
}

const sales = JSON.parse(files.get("market/v1/sales.json"));
const total = meta.collections.reduce((n, c) => n + c.sales, 0);
check("daily buckets cover every sale", sales.tiers.d1.reduce((n, b) => n + b[4], 0) + meta.pendingSales.length, total);
for (const [key, body] of files) if (!key.includes("/book/")) console.log(`${key}: ${body.length} B`);
for (const [id, rows] of Object.entries(sales.tiers)) console.log(`  sales ${id}: ${rows.length} buckets`);

const queued = store.range("o:", "o:~").reduce((n, [, v]) => n + Number(v.slice(0, v.indexOf("|"))), 0);
const kinds = {};
for (const p of points) kinds[p.activity] = (kinds[p.activity] ?? 0) + 1;
console.log(`point events: ${points.length} sent (${new Set(points.map((p) => p.event_key)).size} distinct), ${queued} queued`, kinds);
check("outbox count", meta.outbox, queued);
console.log("warnings:", warnings.length ? [...new Set(warnings)].slice(0, 15) : "none");
console.log(mismatches ? `${mismatches} MISMATCHES` : "Everything matches the contract.");
process.exit(mismatches ? 1 : 0);
