import test from "node:test";
import assert from "node:assert/strict";
import { isMissingFunctionError, pointEventKey, toIngestEvent } from "./points.ts";

const TX = `0x${"a".repeat(64)}`;

test("a resolved award maps to the ingest wire format", () => {
  const event = {
    eventKey: pointEventKey(TX, 7, "sale"),
    kind: "sale" as const,
    collection: "0xABCDEF0000000000000000000000000000000001",
    tokenId: 42n,
    blockNumber: 123n,
    timestamp: 1_700_000_000,
  };
  const award = {
    scope: "other" as const,
    activity: "sale" as const,
    wallet: "0xabcdef0000000000000000000000000000000002",
    points: 75,
    ruleId: "rule",
  };
  const wire = toIngestEvent({ event, award });
  assert.deepEqual(wire, {
    event_key: `${TX}:7:sale`,
    scope: "other",
    activity: "sale",
    wallet: award.wallet,
    collection: event.collection.toLowerCase(),
    token_id: "42",
    tx_hash: TX,
    block_number: 123,
    timestamp: 1_700_000_000,
  });
  assert.doesNotThrow(() => JSON.stringify(wire));
  // Collection-wide offers have no token.
  assert.equal(toIngestEvent({ event: { ...event, tokenId: null }, award }).token_id, null);
});

test("only a missing function selects the pre-migration path", () => {
  assert.equal(isMissingFunctionError({ code: "PGRST202" }), true);
  assert.equal(isMissingFunctionError({ code: "42883" }), true);
  assert.equal(isMissingFunctionError({ code: "23505" }), false);
  assert.equal(isMissingFunctionError(null), false);
});
