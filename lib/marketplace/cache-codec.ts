/**
 * JSON codecs for the localStorage caches.
 *
 * Plain data (collection metadata, sale rows) uses the default codec. Orders
 * carry bigints (listing/offer ids, token ids, prices), which JSON cannot
 * represent, so `BIGINT_CODEC` tags them on the way out and restores them on
 * the way in.
 *
 * Pure (no React, no `@/` imports) so the node test runner can load it.
 */

export interface CacheCodec {
  /** Stable id: snapshots read with different codecs must not collide. */
  id: string;
  stringify(value: unknown): string;
  parse(raw: string): unknown;
}

export const JSON_CODEC: CacheCodec = {
  id: "json",
  stringify: (value) => JSON.stringify(value),
  parse: (raw) => JSON.parse(raw),
};

const BIGINT_TAG = "__bigint";

export const BIGINT_CODEC: CacheCodec = {
  id: "bigint",
  stringify: (value) =>
    JSON.stringify(value, (_key, item) =>
      typeof item === "bigint" ? { [BIGINT_TAG]: item.toString() } : item,
    ),
  parse: (raw) =>
    JSON.parse(raw, (_key, item) =>
      item &&
      typeof item === "object" &&
      typeof (item as Record<string, unknown>)[BIGINT_TAG] === "string"
        ? BigInt((item as Record<string, string>)[BIGINT_TAG])
        : item,
    ),
};
