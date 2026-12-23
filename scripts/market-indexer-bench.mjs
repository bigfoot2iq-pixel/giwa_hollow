/**
 * CPU time of one indexer run on synthetic data (no network):
 * 5,000 open listings in one collection, 100k marketplace events a day.
 *
 *   node --experimental-strip-types scripts/market-indexer-bench.mjs
 */
import { Engine } from "../lib/market-indexer/engine.ts";
import { TOPIC } from "../lib/market-indexer/decode.ts";
import { memoryStore } from "../lib/market-indexer/testing.ts";

const w = (v) => BigInt(v).toString(16).padStart(64, "0");
const t = (v) => `0x${w(v)}`;
const addr = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const [MARKET, NFT, ETH] = [addr(0xaaaa), addr(0x1111), addr(0)];
const START = 1_800_000_000;
let head = 1_000;
let id = 0;
let tx = 0;
let logs = [];
const wallet = () => addr(10_000 + Math.floor(Math.random() * 20_000));
const open = [];
const emit = (address, topics, data) =>
  logs.push({ address, topics, data, blockNumber: `0x${head.toString(16)}`, blockTimestamp: `0x${(START + head).toString(16)}`, blockHash: t(head), transactionIndex: "0x1", removed: false, logIndex: `0x${logs.length.toString(16)}`, transactionHash: t(++tx) });
const list = () => {
  const l = { id: ++id, token: id, seller: wallet() };
  open.push(l);
  emit(MARKET, [TOPIC.listed, t(NFT), t(l.token), t(l.id)], `0x${w(l.seller)}${w(ETH)}${w(10n ** 15n + BigInt(id))}${w(START + 9e7)}`);
};
const event = () => {
  const r = Math.random();
  if (r < 0.35) return list();
  const l = open.splice(Math.floor(Math.random() * open.length), 1)[0];
  if (r < 0.84) return emit(MARKET, [TOPIC.listingCancelled, t(NFT), t(l.token), t(l.id)], `0x${w(l.seller)}`), open.length < 5_000 && list();
  const buyer = wallet();
  emit(NFT, [TOPIC.transfer, t(l.seller), t(buyer), t(l.token)], "0x");
  emit(MARKET, [TOPIC.sale, t(NFT), t(l.token), t(buyer)], `0x${w(l.seller)}${w(ETH)}${w(10n ** 15n)}${w(l.id)}${w(0)}`);
};

let body = "";
const answer = (c) => {
  if (c.method === "eth_blockNumber") return { id: c.id, result: `0x${(head + 2).toString(16)}` };
  const data = c.params[0].data;
  if (!data?.startsWith("0x0373c0bf")) return { id: c.id, error: { message: "not simulated" } };
  const n = Number(`0x${data.slice(74, 138)}`);
  return { id: c.id, result: `0x${w(64)}${w(96 + n * 256)}${w(n)}${[0, 0, 1, 0, 0, 0, 0, 0].map(w).join("").repeat(n)}${w(n)}${w(1).repeat(n)}` };
};
const store = memoryStore();
const make = () =>
  new Engine({
    config: { marketplace: MARKET, deployBlock: 1_000, rpcUrls: ["https://rpc"], supabaseUrl: "https://db", supabaseKey: "k" },
    store,
    bucket: { put: async (_, text) => void new TextEncoder().encode(text) },
    now: () => START + head,
    fetch: async (url, init) => {
      if (url.startsWith("https://db")) return Response.json(url.endsWith("_ingest") ? 1 : { scopes: [], rules: [] });
      const call = JSON.parse(init.body);
      if (call.method === "eth_getLogs") return new Response(body);
      return Response.json(Array.isArray(call) ? call.map(answer) : answer(call));
    },
  });
const flush = () => {
  body = JSON.stringify({ id: 0, result: logs });
  logs = [];
};

head++;
emit(MARKET, [TOPIC.currencyUpdated, t(ETH)], t(1));
emit(MARKET, [TOPIC.collectionAdded, t(NFT)], `0x${w(500)}${w(1)}${w(96)}${w(2)}${"7b7d".padEnd(64, "0")}`);
let engine = make();
for (let i = 0; i < 25; i++) {
  if (i) head++;
  for (let n = 0; n < 200; n++) list();
  flush();
  await engine.tick();
}
flush();
while ((await engine.tick()) === 1) head++;

for (const [name, perDay] of [["100k/day", 100_000], ["10x peak", 1_000_000]]) {
  for (const cold of [false, true]) {
    const times = [];
    for (let i = 0; i < 400; i++) {
      head += 20;
      for (let n = 0; n < Math.round((perDay / 86_400) * 20); n++) event();
      flush();
      if (cold) engine = make();
      const before = process.cpuUsage();
      await engine.tick();
      const used = process.cpuUsage(before);
      times.push((used.user + used.system) / 1_000);
    }
    times.sort((a, b) => a - b);
    const p = (q) => times[Math.floor(times.length * q)].toFixed(1);
    console.log(`${name}, ${cold ? "state reloaded every run" : "state in memory"}: median ${p(0.5)} ms, p95 ${p(0.95)} ms, max ${p(0.999)} ms (${open.length} listings)`);
  }
}
const meta = JSON.parse(store.get("meta"));
console.log(`written so far that day: ${meta.rows} rows, ${meta.puts} files`);
