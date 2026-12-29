import assert from "node:assert/strict";
import test from "node:test";
import { handleMediaRequest, type ImageResizer, type MediaBucket, type MediaObject } from "./mirror.ts";

const CID = "bafkreigiitxozyr6evd33j7g757u3cl56qtykckoi5c3bfvclhhfdjy5li";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JSON_BYTES = new TextEncoder().encode('{"name":"A Rank","image":"ipfs://x"}');

function memoryBucket(seed: Record<string, { bytes: Uint8Array<ArrayBuffer>; contentType: string }> = {}) {
  const store = new Map(Object.entries(seed));
  const puts: string[] = [];
  const bucket: MediaBucket = {
    async get(key) {
      const hit = store.get(key);
      if (!hit) return null;
      const object: MediaObject = {
        body: new Response(hit.bytes).body!,
        size: hit.bytes.byteLength,
        httpMetadata: { contentType: hit.contentType },
      };
      return object;
    },
    async put(key, value, options) {
      puts.push(key);
      store.set(key, {
        bytes: new Uint8Array(value as ArrayBuffer),
        contentType: options?.httpMetadata?.contentType ?? "",
      });
      return null;
    },
  };
  return { bucket, store, puts };
}

function context() {
  const pending: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p) }, settle: () => Promise.all(pending) };
}

const request = (path: string, method = "GET") => new Request(`https://www.ariwa.xyz${path}`, { method });

/** A fake upstream: per-gateway behaviour keyed by the gateway host. */
function upstream(routes: Record<string, (url: string, signal?: AbortSignal | null) => Promise<Response>>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const host = new URL(url).host;
    const route = routes[host];
    if (!route) return new Response("no route", { status: 404 });
    return route(url, init?.signal);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const GATEWAYS = [
  { base: "https://fast.example/ipfs/", delayMs: 0 },
  { base: "https://slow.example/ipfs/", delayMs: 0 },
  { base: "https://hedge.example/ipfs/", delayMs: 30 },
];

function slow(ms: number, body: Uint8Array<ArrayBuffer>) {
  return (_url: string, signal?: AbortSignal | null) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response(body)), ms);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
}

test("mirror hit: serves the stored object without touching any gateway", async () => {
  const { bucket } = memoryBucket({ [`ipfs/${CID}`]: { bytes: PNG, contentType: "image/png" } });
  const { fetchImpl, calls } = upstream({});
  const { ctx } = context();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}`), { MEDIA_BUCKET: bucket }, ctx, {
    fetch: fetchImpl,
    gateways: GATEWAYS,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.match(response.headers.get("cache-control") ?? "", /immutable/);
  assert.equal(response.headers.get("x-ariwa-media"), "hit");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG);
  assert.equal(calls.length, 0);
});

test("mirror miss: the fastest gateway wins, the bytes are stored and returned", async () => {
  const { bucket, store, puts } = memoryBucket();
  const { fetchImpl, calls } = upstream({
    "fast.example": slow(5, JSON_BYTES),
    "slow.example": slow(500, JSON_BYTES),
    "hedge.example": slow(5, JSON_BYTES),
  });
  const { ctx, settle } = context();
  const started = Date.now();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}/1.json`), { MEDIA_BUCKET: bucket }, ctx, {
    fetch: fetchImpl,
    gateways: GATEWAYS,
  });
  assert.ok(Date.now() - started < 400, "did not wait for the slow gateway");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("x-ariwa-media"), "fill");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), JSON_BYTES);
  await settle();
  assert.deepEqual(puts, [`ipfs/${CID}/1.json`]);
  assert.equal(store.get(`ipfs/${CID}/1.json`)?.contentType, "application/json");
  // The hedge gateway only starts when the first wave has not answered yet.
  assert.ok(!calls.some((url) => url.includes("hedge.example")));
  assert.ok(calls.includes(`https://fast.example/ipfs/${CID}/1.json`));
});

test("mirror miss: a hedged gateway rescues a stalled first wave", async () => {
  const { bucket } = memoryBucket();
  const { fetchImpl } = upstream({
    "fast.example": slow(2_000, PNG),
    "slow.example": async () => new Response("rate limited", { status: 429 }),
    "hedge.example": slow(5, PNG),
  });
  const { ctx } = context();
  const started = Date.now();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}`), { MEDIA_BUCKET: bucket }, ctx, {
    fetch: fetchImpl,
    gateways: GATEWAYS,
  });
  assert.ok(Date.now() - started < 1_000);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
});

test("refuses markup so the media origin can never serve a page", async () => {
  const { bucket, puts } = memoryBucket();
  const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
  const { fetchImpl } = upstream({
    "fast.example": async () => new Response(html, { headers: { "content-type": "image/png" } }),
    "slow.example": async () => new Response(html),
    "hedge.example": async () => new Response(html),
  });
  const { ctx, settle } = context();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}`), { MEDIA_BUCKET: bucket }, ctx, {
    fetch: fetchImpl,
    gateways: GATEWAYS,
  });
  assert.equal(response.status, 415);
  assert.equal(response.headers.get("cache-control"), "no-store");
  await settle();
  assert.deepEqual(puts, []);
});

test("refuses oversized files without storing them", async () => {
  const { bucket, puts } = memoryBucket();
  const big = new Uint8Array(64);
  big.set(PNG);
  const { fetchImpl } = upstream({
    "fast.example": async () => new Response(big),
    "slow.example": async () => new Response(big),
    "hedge.example": async () => new Response(big),
  });
  const { ctx, settle } = context();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}`), { MEDIA_BUCKET: bucket }, ctx, {
    fetch: fetchImpl,
    gateways: GATEWAYS,
    maxImageBytes: 32,
  });
  assert.equal(response.status, 413);
  await settle();
  assert.deepEqual(puts, []);
});

test("every gateway failing is a 502 that nobody caches", async () => {
  const { bucket } = memoryBucket();
  const { fetchImpl } = upstream({
    "fast.example": async () => new Response("gone", { status: 504 }),
    "slow.example": async () => {
      throw new TypeError("network down");
    },
    "hedge.example": async () => new Response("rate limited", { status: 429 }),
  });
  const { ctx } = context();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}`), { MEDIA_BUCKET: bucket }, ctx, {
    fetch: fetchImpl,
    gateways: GATEWAYS,
  });
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("bad paths and methods are rejected before any lookup", async () => {
  const { bucket } = memoryBucket();
  const { fetchImpl, calls } = upstream({});
  const { ctx } = context();
  const options = { fetch: fetchImpl, gateways: GATEWAYS };
  const env = { MEDIA_BUCKET: bucket };
  assert.equal((await handleMediaRequest(request("/media/ipfs/not-a-cid"), env, ctx, options)).status, 400);
  assert.equal((await handleMediaRequest(request(`/media/ipfs/${CID}/../x`), env, ctx, options)).status, 400);
  assert.equal((await handleMediaRequest(request(`/media/ipfs/${CID}`, "POST"), env, ctx, options)).status, 405);
  assert.equal(calls.length, 0);
});

test("HEAD answers with headers only", async () => {
  const { bucket } = memoryBucket({ [`ipfs/${CID}`]: { bytes: PNG, contentType: "image/png" } });
  const { ctx } = context();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}`, "HEAD"), { MEDIA_BUCKET: bucket }, ctx, {
    gateways: GATEWAYS,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal((await response.arrayBuffer()).byteLength, 0);
});

test("without a bucket binding the route still proxies (nothing is stored)", async () => {
  const { fetchImpl } = upstream({
    "fast.example": async () => new Response(PNG),
    "slow.example": async () => new Response(PNG),
    "hedge.example": async () => new Response(PNG),
  });
  const { ctx } = context();
  const response = await handleMediaRequest(request(`/media/ipfs/${CID}`), {}, ctx, {
    fetch: fetchImpl,
    gateways: GATEWAYS,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG);
});

const WEBP = new Uint8Array([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")]);

/** A stand-in for the Cloudflare Images binding that answers with `body`. */
function resizer(body: () => Uint8Array<ArrayBuffer>) {
  const widths: number[] = [];
  const images: ImageResizer = {
    input: () => ({
      transform: ({ width }) => {
        widths.push(width);
        return { output: async () => ({ response: () => new Response(body()) }) };
      },
    }),
  };
  return { images, widths };
}

test("a resized copy is made once, from the mirrored original, and stored beside it", async () => {
  const { bucket, puts } = memoryBucket({ [`ipfs/${CID}`]: { bytes: PNG, contentType: "image/png" } });
  const { fetchImpl, calls } = upstream({});
  const { images, widths } = resizer(() => WEBP);
  const { ctx, settle } = context();
  const env = { MEDIA_BUCKET: bucket, IMAGES: images };
  const load = () => handleMediaRequest(request(`/media/w800/ipfs/${CID}`), env, ctx, { fetch: fetchImpl, gateways: GATEWAYS });

  const first = await load();
  assert.equal(first.headers.get("content-type"), "image/webp");
  assert.deepEqual(new Uint8Array(await first.arrayBuffer()), WEBP);
  await settle();
  assert.deepEqual(puts, [`w800/ipfs/${CID}`]);

  assert.equal((await load()).headers.get("x-ariwa-media"), "hit");
  assert.deepEqual(widths, [800]);
  assert.equal(calls.length, 0, "never asked a gateway");
});

test("a picture that cannot be resized is served as it is, and not stored as resized", async () => {
  const quotaReached = resizer(() => {
    throw new Error("9422");
  });
  const errorBody = resizer(() => new TextEncoder().encode("ERROR 9422"));
  for (const IMAGES of [undefined, quotaReached.images, errorBody.images]) {
    const { bucket, puts } = memoryBucket();
    const { fetchImpl } = upstream({ "fast.example": async () => new Response(PNG) });
    const { ctx, settle } = context();
    const response = await handleMediaRequest(request(`/media/w800/ipfs/${CID}`), { MEDIA_BUCKET: bucket, IMAGES }, ctx, {
      fetch: fetchImpl,
      gateways: GATEWAYS,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal(response.headers.get("cache-control"), "public, max-age=86400");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG);
    await settle();
    assert.deepEqual(puts, [`ipfs/${CID}`]);
  }
});

test("metadata has no resized copy", async () => {
  const { bucket } = memoryBucket({ [`ipfs/${CID}`]: { bytes: JSON_BYTES, contentType: "application/json" } });
  const { ctx } = context();
  const response = await handleMediaRequest(request(`/media/w800/ipfs/${CID}`), { MEDIA_BUCKET: bucket }, ctx, {});
  assert.equal(response.status, 415);
});
