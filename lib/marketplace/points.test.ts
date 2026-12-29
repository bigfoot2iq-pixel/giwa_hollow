import assert from "node:assert/strict";
import test from "node:test";
import {
  POINT_ACTIVITIES,
  activityWallet,
  canAwardWithinInterval,
  classifyPointScope,
  describePointWindow,
  eventWithinWindow,
  formatPoints,
  isPointActivityAllowedForScope,
  normalizePointWindowHours,
  pointAwardKey,
  pointScopeStatus,
  resolvePointAward,
  sumWalletPoints,
  type AwardableEvent,
  type PointRule,
  type PointScopeConfig,
} from "./points.ts";
import { ruleCreateSchema, scopeUpdateSchema } from "./points-schemas.ts";

const ARIWA = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = 1_800_000_000;
const HOUR = 3600;

const scopes = (): PointScopeConfig[] => [
  { scope: "ariwa", enabled: true, windowHours: 24 },
  { scope: "other", enabled: true, windowHours: 48 },
];

const rules = (): PointRule[] => [
  { id: "r1", scope: "ariwa", activity: "sale", points: 100, enabled: true },
  { id: "r2", scope: "other", activity: "sale", points: 10, enabled: true },
  { id: "r3", scope: "ariwa", activity: "listing", points: 5, enabled: true },
];

const sale = (collection: string, timestamp = NOW): AwardableEvent => ({
  eventKey: `0xabc:1:${collection}:${timestamp}`,
  kind: "sale",
  collection,
  from: SELLER,
  to: BUYER,
  txHash: "0xabc",
  blockNumber: 100,
  timestamp,
});

test("points: ARIWA collection is its own scope, all others share one", () => {
  const options = { ariwaAddress: ARIWA };
  assert.equal(classifyPointScope(ARIWA, options), "ariwa");
  assert.equal(classifyPointScope(ARIWA.toUpperCase().replace("0X", "0x"), options), "ariwa");
  assert.equal(classifyPointScope(OTHER, options), "other");
  // Without a configured ARIWA address, the slug is the fallback.
  assert.equal(classifyPointScope({ address: OTHER, slug: "ariwa" }), "ariwa");
  assert.equal(classifyPointScope({ address: OTHER, slug: "other-collection" }), "other");
  // A known ARIWA address always wins over a misleading slug.
  assert.equal(classifyPointScope({ address: OTHER, slug: "ariwa" }, options), "other");
});

test("points: a buy credits the buyer from its collection's pool only", () => {
  const options = { ariwaAddress: ARIWA, now: NOW };
  const ariwaAward = resolvePointAward(sale(ARIWA), scopes(), rules(), options);
  assert.deepEqual(ariwaAward, {
    scope: "ariwa",
    activity: "sale",
    wallet: BUYER,
    points: 100,
    ruleId: "r1",
  });
  const otherAward = resolvePointAward(sale(OTHER), scopes(), rules(), options);
  assert.deepEqual(otherAward, {
    scope: "other",
    activity: "sale",
    wallet: BUYER,
    points: 10,
    ruleId: "r2",
  });
  // The same buy cannot match both pools: only one rule wins and the pool is
  // determined by the event's collection.
  assert.equal(ariwaAward?.scope !== otherAward?.scope, true);
  // A second other collection uses the same global pool/rules.
  const third = "0x3333333333333333333333333333333333333333";
  assert.equal(resolvePointAward(sale(third), scopes(), rules(), options)?.scope, "other");
  // With no ARIWA contract configured, the collection slug is the fallback.
  const bySlug = resolvePointAward(
    { ...sale(OTHER), collectionSlug: "ariwa" },
    scopes(),
    rules(),
    { now: NOW },
  );
  assert.equal(bySlug?.scope, "ariwa");
  assert.equal(bySlug?.points, 100);
});

test("points: activities credit the actor and respect their rule", () => {
  assert.equal(activityWallet({ kind: "sale", from: SELLER, to: BUYER }), BUYER);
  assert.equal(activityWallet({ kind: "sell", from: SELLER, to: BUYER }), SELLER);
  assert.equal(activityWallet({ kind: "listing", from: SELLER, to: BUYER }), SELLER);
  assert.equal(activityWallet({ kind: "offer", from: BUYER, to: SELLER }), BUYER);
  assert.equal(activityWallet({ kind: "collection_offer", from: BUYER }), BUYER);
  assert.equal(activityWallet({ kind: "transfer", from: SELLER, to: BUYER }), SELLER);
  assert.equal(activityWallet({ kind: "mint", from: "0x0000000000000000000000000000000000000000", to: BUYER }), BUYER);
  assert.equal(activityWallet({ kind: "sale", from: SELLER, to: "0x0000000000000000000000000000000000000000" }), null);
  assert.equal(activityWallet({ kind: "sale", from: SELLER }), null);

  const listing: AwardableEvent = {
    eventKey: "0xdef:2",
    kind: "listing",
    collection: ARIWA,
    from: SELLER,
    timestamp: NOW,
  };
  const award = resolvePointAward(listing, scopes(), rules(), { ariwaAddress: ARIWA, now: NOW });
  assert.equal(award?.wallet, SELLER);
  assert.equal(award?.points, 5);
});

test("points: disabled rules and missing rules earn nothing", () => {
  const options = { ariwaAddress: ARIWA, now: NOW };
  const disabled = rules().map((rule) => (rule.id === "r1" ? { ...rule, enabled: false } : rule));
  assert.equal(resolvePointAward(sale(ARIWA), scopes(), disabled, options), null);
  const noRule = rules().filter((rule) => rule.activity !== "listing");
  const listing: AwardableEvent = {
    eventKey: "0xdef:3",
    kind: "listing",
    collection: ARIWA,
    from: SELLER,
    timestamp: NOW,
  };
  assert.equal(resolvePointAward(listing, scopes(), noRule, options), null);
});

test("points: ARIWA token buy/sell rules belong to the ARIWA pool", () => {
  const options = { ariwaAddress: ARIWA, now: NOW };
  const tokenRules: PointRule[] = [
    ...rules(),
    { id: "r4", scope: "ariwa", activity: "token_buy", points: 30, enabled: true },
    { id: "r5", scope: "ariwa", activity: "token_sell", points: 20, enabled: true },
  ];
  const tokenBuy: AwardableEvent = {
    eventKey: "0xswap:1:token_buy",
    kind: "token_buy",
    collection: OTHER,
    scope: "ariwa",
    from: BUYER,
    to: BUYER,
    txHash: "0xfeed",
    blockNumber: 200,
    timestamp: NOW,
  };
  assert.deepEqual(resolvePointAward(tokenBuy, scopes(), tokenRules, options), {
    scope: "ariwa",
    activity: "token_buy",
    wallet: BUYER,
    points: 30,
    ruleId: "r4",
  });
  const tokenSell: AwardableEvent = {
    ...tokenBuy,
    eventKey: "0xswap:2:token_sell",
    kind: "token_sell",
    from: SELLER,
    to: SELLER,
  };
  assert.deepEqual(resolvePointAward(tokenSell, scopes(), tokenRules, options), {
    scope: "ariwa",
    activity: "token_sell",
    wallet: SELLER,
    points: 20,
    ruleId: "r5",
  });
  // Token rules are allowed only in the ARIWA pool.
  assert.equal(isPointActivityAllowedForScope("ariwa", "token_buy"), true);
  assert.equal(isPointActivityAllowedForScope("ariwa", "token_sell"), true);
  assert.equal(isPointActivityAllowedForScope("other", "token_buy"), false);
  assert.equal(isPointActivityAllowedForScope("other", "token_sell"), false);
  assert.equal(isPointActivityAllowedForScope("other", "sale"), true);
  assert.equal(ruleCreateSchema.safeParse({ scope: "ariwa", activity: "token_buy", points: 25 }).success, true);
  assert.equal(ruleCreateSchema.safeParse({ scope: "other", activity: "token_buy", points: 25 }).success, false);
  assert.equal(ruleCreateSchema.safeParse({ scope: "other", activity: "token_sell", points: 25 }).success, false);
  // The token rule respects the same rolling ARIWA interval.
  assert.equal(resolvePointAward({ ...tokenBuy, timestamp: NOW - 24 * HOUR - 1 }, scopes(), tokenRules, options), null);
});

test("points: each scope enforces its rolling interval", () => {
  const options = { ariwaAddress: ARIWA, now: NOW };
  const configs = scopes();
  // ARIWA has 24h, other has 48h.
  assert.equal(eventWithinWindow(NOW, configs[0], NOW), true);
  assert.equal(eventWithinWindow(NOW - 24 * HOUR, configs[0], NOW), true);
  assert.equal(eventWithinWindow(NOW - 24 * HOUR - 1, configs[0], NOW), false);
  assert.equal(eventWithinWindow(NOW - 30 * HOUR, configs[0], NOW), false);
  assert.equal(eventWithinWindow(NOW - 30 * HOUR, configs[1], NOW), true);

  assert.equal(
    resolvePointAward(sale(ARIWA, NOW - 24 * HOUR - 1), configs, rules(), options),
    null,
  );
  assert.equal(
    resolvePointAward(sale(OTHER, NOW - 30 * HOUR), configs, rules(), options)?.points,
    10,
  );

  // Disabled scope stops awards even inside its interval.
  const off = configs.map((config) => (config.scope === "ariwa" ? { ...config, enabled: false } : config));
  assert.equal(resolvePointAward(sale(ARIWA), off, rules(), options), null);
  assert.equal(resolvePointAward(sale(OTHER), off, rules(), options)?.scope, "other");
});

test("points: each activity awards at most once per wallet per interval", () => {
  assert.equal(canAwardWithinInterval(undefined, NOW, 24), true);
  assert.equal(canAwardWithinInterval(null, NOW, 24), true);
  assert.equal(canAwardWithinInterval(NOW - 23 * HOUR, NOW, 24), false);
  assert.equal(canAwardWithinInterval(NOW - 24 * HOUR, NOW, 24), true);
  assert.equal(canAwardWithinInterval(NOW - 47 * HOUR, NOW, 48), false);
  assert.equal(canAwardWithinInterval(NOW - 48 * HOUR, NOW, 48), true);
  // An older event cannot be awarded after a newer award for the same key.
  assert.equal(canAwardWithinInterval(NOW, NOW - HOUR, 24), false);

  assert.equal(pointAwardKey(BUYER.toUpperCase().replace("0X", "0x"), "ariwa", "sale"), `${BUYER}|ariwa|sale`);
  assert.notEqual(
    pointAwardKey(BUYER, "ariwa", "sale"),
    pointAwardKey(BUYER, "ariwa", "listing"),
  );
});

test("points: scope status and interval descriptions", () => {
  assert.equal(pointScopeStatus({ enabled: false }), "disabled");
  assert.equal(pointScopeStatus({ enabled: true }), "open");
  assert.equal(
    describePointWindow({ enabled: false, windowHours: 24 }),
    "Disabled",
  );
  assert.equal(
    describePointWindow({ enabled: true, windowHours: 24 }),
    "One award per activity every 24 hours",
  );
  assert.equal(
    describePointWindow({ enabled: true, windowHours: 1 }),
    "One award per activity every 1 hour",
  );
  assert.equal(normalizePointWindowHours(0), 1);
  assert.equal(normalizePointWindowHours(99999), 8760);
  assert.equal(normalizePointWindowHours("48"), 48);
});

test("points: balances sum scopes and validation enforces ranges", () => {
  const wallet = sumWalletPoints([
    { scope: "ariwa", points: 100 },
    { scope: "ariwa", points: "25" },
    { scope: "other", points: 10 },
  ]);
  assert.deepEqual(wallet, { ariwa: 125, other: 10, total: 135 });
  assert.equal(formatPoints(12345), "12,345");
  assert.equal(formatPoints(undefined), "0");

  assert.equal(ruleCreateSchema.safeParse({ scope: "ariwa", activity: "sale", points: 50 }).success, true);
  assert.equal(ruleCreateSchema.safeParse({ scope: "ariwa", activity: "sale", points: 0 }).success, false);
  assert.equal(ruleCreateSchema.safeParse({ scope: "nope", activity: "sale", points: 5 }).success, false);
  assert.equal(ruleCreateSchema.safeParse({ scope: "other", activity: "not-real", points: 5 }).success, false);
  assert.equal(scopeUpdateSchema.safeParse({}).success, false);
  assert.equal(scopeUpdateSchema.safeParse({ windowHours: 24 }).success, true);
  assert.equal(scopeUpdateSchema.safeParse({ windowHours: 48 }).success, true);
  assert.equal(scopeUpdateSchema.safeParse({ windowHours: 0 }).success, false);
  assert.equal(scopeUpdateSchema.safeParse({ windowHours: 1.5 }).success, false);
  assert.equal(scopeUpdateSchema.safeParse({ windowStart: NOW }).success, false);
  assert.equal(new Set(POINT_ACTIVITIES).size, POINT_ACTIVITIES.length);
});
