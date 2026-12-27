import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeDataJson,
  normalizeSlug,
  parseCollectionMetadata,
  parseTokenJson,
  resolveMediaUrl,
  safeLink,
  serializeCollectionMetadata,
  verificationFields,
  verificationTier,
  slugify,
} from "./metadata.ts";
import {
  manifestImage,
  manifestName,
  manifestRank,
  manifestTraits,
  matchesTraits,
  prepareManifest,
  type RawManifest,
} from "./manifest.ts";
import { formatAmount, parseAmountInput, timeAgo, timeLeft } from "./format.ts";
import { requestSchema } from "./requests.ts";

const ADDRESS = "0x511082932f7182Fd3676f9Cf9742A5bF083B50BD";

test("media URLs: safe schemes resolve, unsafe ones are dropped", () => {
  assert.equal(resolveMediaUrl("/brand/ariwa-icon.webp"), "/brand/ariwa-icon.webp");
  assert.equal(resolveMediaUrl("ipfs://bafyabc/1.png"), "https://gateway.pinata.cloud/ipfs/bafyabc/1.png");
  assert.equal(resolveMediaUrl("ipfs://ipfs/bafyabc/1.png"), "https://gateway.pinata.cloud/ipfs/bafyabc/1.png");
  assert.equal(resolveMediaUrl("ar://tx123"), "https://arweave.net/tx123");
  assert.equal(resolveMediaUrl("https://example.com/a.png"), "https://example.com/a.png");
  assert.equal(resolveMediaUrl("http://gw.example/ipfs/bafyx/2.png"), "https://gateway.pinata.cloud/ipfs/bafyx/2.png");
  assert.equal(resolveMediaUrl("javascript:alert(1)"), undefined);
  assert.equal(resolveMediaUrl("//evil.example/x.png"), undefined);
  assert.equal(resolveMediaUrl("data:text/html,<script>"), undefined);
  assert.ok(resolveMediaUrl("data:image/png;base64,AAAA")?.startsWith("data:image/png"));
  assert.equal(resolveMediaUrl(42), undefined);
});

test("links only allow http(s)", () => {
  assert.equal(safeLink("https://x.com/ARIWA_on_Giwa"), "https://x.com/ARIWA_on_Giwa");
  assert.equal(safeLink("javascript:alert(1)"), undefined);
  assert.equal(safeLink("not a url"), undefined);
});

test("collection metadata parses defensively", () => {
  const meta = parseCollectionMetadata(
    JSON.stringify({
      name: "ARIWA",
      slug: "ARIWA",
      image: "javascript:bad",
      website: "https://www.ariwa.xyz",
      manifest: "//evil.example/m.json",
      thumbnail: "/marketplace/ariwa/thumbs/{id}.webp",
      startTokenId: 1,
      supply: "2222",
      featured: true,
      verified: true,
    }),
    ADDRESS,
  );
  assert.equal(meta.name, "ARIWA");
  assert.equal(meta.slug, "ariwa");
  assert.equal(meta.image, undefined);
  assert.equal(meta.manifest, undefined);
  assert.equal(meta.thumbnail, "/marketplace/ariwa/thumbs/{id}.webp");
  assert.equal(meta.supply, 2222);
  assert.equal(meta.featured, true);
  assert.equal(meta.verified, true);

  const broken = parseCollectionMetadata("{not json", ADDRESS);
  assert.equal(broken.slug, ADDRESS.toLowerCase());
  assert.match(broken.name, /^Collection 0x5110/);
});

test("slugs", () => {
  assert.equal(slugify("Hollow Résidents!! 2"), "hollow-residents-2");
  assert.equal(normalizeSlug("ok-slug"), "ok-slug");
  assert.equal(normalizeSlug("-bad"), null);
  assert.equal(normalizeSlug("has space"), null);
});

test("serialize drops empty fields and round-trips", () => {
  const raw = serializeCollectionMetadata({ name: "X", slug: "x", description: "", featured: false, verified: false, supply: 10 });
  assert.deepEqual(JSON.parse(raw), { name: "X", slug: "x", supply: 10 });
  assert.equal(parseCollectionMetadata(raw, ADDRESS).supply, 10);
});

test("verification tiers round-trip, and gold needs verified", () => {
  const base = { name: "X", slug: "x" };
  const stored = (tier: "none" | "standard" | "gold") =>
    serializeCollectionMetadata({ ...base, verified: true, verifiedTier: "gold", ...verificationFields(tier) });
  // Standard keeps the shape collections were verified with before gold existed.
  assert.deepEqual(JSON.parse(stored("none")), base);
  assert.deepEqual(JSON.parse(stored("standard")), { ...base, verified: true });
  assert.deepEqual(JSON.parse(stored("gold")), { ...base, verified: true, verifiedTier: "gold" });
  for (const tier of ["none", "standard", "gold"] as const) {
    assert.equal(verificationTier(parseCollectionMetadata(stored(tier), ADDRESS)), tier);
  }
  const parse = (extra: object) => verificationTier(parseCollectionMetadata(JSON.stringify({ ...base, ...extra }), ADDRESS));
  assert.equal(parse({ verifiedTier: "gold" }), "none");
  assert.equal(parse({ verified: true, verifiedTier: "platinum" }), "standard");
});

test("token JSON: attributes, data URIs, image fallbacks", () => {
  const parsed = parseTokenJson({
    name: "Arriwa #1",
    image: "ipfs://bafyimg/1.png",
    attributes: [
      { trait_type: "Background", value: "Dark " },
      { trait_type: "Level", value: 3 },
      { value: "" },
    ],
  });
  assert.equal(parsed.name, "Arriwa #1");
  assert.equal(parsed.image, "https://gateway.pinata.cloud/ipfs/bafyimg/1.png");
  assert.deepEqual(parsed.traits, [
    { type: "Background", value: "Dark" },
    { type: "Level", value: "3" },
  ]);
  const encoded = `data:application/json;base64,${Buffer.from(JSON.stringify({ name: "On-chain" })).toString("base64")}`;
  assert.deepEqual(decodeDataJson(encoded), { name: "On-chain" });
  assert.deepEqual(decodeDataJson(`data:application/json,${encodeURIComponent('{"a":1}')}`), { a: 1 });
  assert.deepEqual(parseTokenJson(null).traits, []);
});

const RAW: RawManifest = {
  version: 1,
  slug: "demo",
  startId: 1,
  count: 4,
  traits: [
    { type: "Hat", values: ["Beanie", "Crown"] },
    { type: "Eyes", values: ["Blue", "Gold"] },
  ],
  // token 4 has a crown (1/4) and gold eyes (1/4): rarest
  tokens: [
    [0, 0],
    [0, 0],
    [0, 0],
    [1, 1],
  ],
  imageTemplate: "ipfs://bafyimg/{id}.png",
  nameTemplate: "Demo #{id}",
};

test("manifest: counts, rarity ranks, names, images", () => {
  const m = prepareManifest(RAW);
  assert.deepEqual(m.valueCounts, [[3, 1], [3, 1]]);
  assert.equal(manifestRank(m, 4), 1);
  assert.equal(manifestRank(m, 1), 2);
  assert.equal(manifestRank(m, 99), undefined);
  assert.equal(manifestName(m, 2), "Demo #2");
  assert.equal(manifestImage(m, 3), "https://gateway.pinata.cloud/ipfs/bafyimg/3.png");
  const traits = manifestTraits(m, 4);
  assert.deepEqual(traits.map((t) => [t.type, t.value, t.count]), [["Hat", "Crown", 1], ["Eyes", "Gold", 1]]);
  assert.equal(traits[0].share, 0.25);
});

test("manifest trait filter: OR within a trait, AND across traits", () => {
  const m = prepareManifest(RAW);
  assert.equal(matchesTraits(m, 1, {}), true);
  assert.equal(matchesTraits(m, 1, { 0: new Set([1]) }), false);
  assert.equal(matchesTraits(m, 4, { 0: new Set([0, 1]) }), true);
  assert.equal(matchesTraits(m, 4, { 0: new Set([1]), 1: new Set([0]) }), false);
  assert.equal(matchesTraits(m, 4, { 0: new Set([1]), 1: new Set([1]) }), true);
});

test("amount formatting never rounds a real price to zero", () => {
  assert.equal(formatAmount(10n ** 18n), "1");
  assert.equal(formatAmount(15n * 10n ** 17n), "1.5");
  assert.equal(formatAmount(42n * 10n ** 13n), "0.00042");
  assert.equal(formatAmount(1n), "<0.00000001");
  assert.equal(formatAmount(12_500n * 10n ** 18n), "12.5K");
  assert.equal(formatAmount(0n), "0");
  assert.equal(formatAmount(undefined), "—");
  // exact mode for fee breakdowns
  assert.equal(formatAmount(4625n * 10n ** 13n), "0.0462");
  assert.equal(formatAmount(4625n * 10n ** 13n, 18, { compact: false }), "0.04625");
});

test("price input parsing", () => {
  assert.equal(parseAmountInput("0.5"), 5n * 10n ** 17n);
  assert.equal(parseAmountInput(".25"), 25n * 10n ** 16n);
  assert.equal(parseAmountInput("1,000"), 1000n * 10n ** 18n);
  assert.equal(parseAmountInput("0"), null);
  assert.equal(parseAmountInput("abc"), null);
  assert.equal(parseAmountInput("1.2.3"), null);
  assert.equal(parseAmountInput("0.0000000000000000001"), null);
});

test("relative times", () => {
  assert.equal(timeAgo(1000, 1010), "just now");
  assert.equal(timeAgo(1000, 1000 + 7200), "2h ago");
  assert.equal(timeLeft(2000, 1000), "in 17m");
  assert.equal(timeLeft(1000, 1000), "expired");
  assert.equal(timeLeft(1000 + 3 * 86_400, 1000), "in 3d");
});

const VALID_REQUEST = {
  contract_address: ADDRESS,
  collection_name: "Hollow Residents",
  slug: "hollow-residents",
  description: "A soft collection of residents living on GIWA.",
  logo_url: "ipfs://bafylogo/logo.png",
  website_url: "hollow.example",
  royalty_bps: 500,
  royalty_receiver: ADDRESS,
  contact_x: "@hollow_nft",
};

test("listing request validation", () => {
  const ok = requestSchema.safeParse(VALID_REQUEST);
  assert.equal(ok.success, true);
  if (ok.success) {
    assert.equal(ok.data.website_url, "https://hollow.example/");
    assert.equal(ok.data.contact_x, "hollow_nft");
    assert.equal(ok.data.logo_url, "ipfs://bafylogo/logo.png");
  }

  const issues = (input: object) => {
    const r = requestSchema.safeParse({ ...VALID_REQUEST, ...input });
    return r.success ? [] : r.error.issues.map((i) => String(i.path[0]));
  };
  assert.deepEqual(issues({ contract_address: "0x123" }), ["contract_address"]);
  assert.deepEqual(issues({ royalty_bps: 1500 }), ["royalty_bps"]);
  assert.deepEqual(issues({ royalty_receiver: null }), ["royalty_receiver"]);
  assert.deepEqual(issues({ contact_x: null }), ["contact_email"]);
  assert.deepEqual(issues({ slug: "account" }), ["slug"]);
  assert.deepEqual(issues({ website_url: "javascript:alert(1)" }), ["website_url"]);
  assert.deepEqual(issues({ description: "too short" }), ["description"]);
});
