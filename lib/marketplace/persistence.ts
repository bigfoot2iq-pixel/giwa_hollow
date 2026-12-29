"use client";

import { useSyncExternalStore } from "react";
import { JSON_CODEC, type CacheCodec } from "./cache-codec";

/**
 * Tiny localStorage cache so a repeat visit can paint the marketplace table
 * with the numbers it saw last time while the chain is re-read in the
 * background. React Query already keeps data for the session; this survives a
 * reload, which is what made the 24h column show skeletons every time.
 *
 * Everything is best-effort: private mode, a full quota, or corrupted JSON all
 * fall back to "no cache" rather than breaking the page.
 */

export interface CachedEntry<T> {
  data: T;
  /** Date.now() when it was written. */
  savedAt: number;
}

/** Ignore anything older than this: stale numbers are worse than a skeleton. */
export const MAX_PLACEHOLDER_AGE_MS = 60 * 60_000;

/** In-memory fallback for browsers where localStorage throws. */
const memory = new Map<string, string>();

/**
 * Entries already read or written, keyed by codec + storage key. An order book
 * is hundreds of KB of text, so it is read from localStorage and parsed at most
 * once per page load instead of on every render.
 */
const entries = new Map<string, CachedEntry<unknown> | null>();

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function rawValue(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return storage()?.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

function parse(raw: string | null, codec: CacheCodec): CachedEntry<unknown> | null {
  if (!raw) return null;
  try {
    const parsed = codec.parse(raw) as CachedEntry<unknown>;
    if (typeof parsed?.savedAt !== "number" || parsed.data === undefined) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** The stored entry, or null when missing, unreadable, or older than `maxAgeMs`. */
export function readCache<T>(
  key: string,
  maxAgeMs = Number.POSITIVE_INFINITY,
  codec: CacheCodec = JSON_CODEC,
): CachedEntry<T> | null {
  const id = `${codec.id}:${key}`;
  let entry = entries.get(id) as CachedEntry<T> | null | undefined;
  if (entry === undefined) {
    entry = parse(rawValue(key), codec) as CachedEntry<T> | null;
    if (typeof window !== "undefined") entries.set(id, entry);
  }
  if (!entry) return null;
  return Date.now() - entry.savedAt <= maxAgeMs ? entry : null;
}

export function writeCache<T>(key: string, data: T, codec: CacheCodec = JSON_CODEC): void {
  if (typeof window === "undefined") return;
  const entry = { data, savedAt: Date.now() } satisfies CachedEntry<T>;
  const raw = codec.stringify(entry);
  const store = storage();
  let saved = false;
  if (store) {
    try {
      store.setItem(key, raw);
      saved = true;
    } catch {
      // Quota or private mode: keep it in memory for this session.
    }
  }
  if (!saved) memory.set(key, raw);
  entries.set(`${codec.id}:${key}`, entry);
}

/**
 * Nothing to subscribe to: a cached value only stands in until the live one
 * arrives through React Query, which does its own re-rendering.
 */
const subscribe = () => () => {};

/**
 * The cached value for `key`, or null. Hydration-safe: the server and the first
 * client render see null (matching the prerendered HTML), then React reads the
 * stored value right after hydration.
 */
export function useCachedValue<T>(
  key: string,
  maxAgeMs = MAX_PLACEHOLDER_AGE_MS,
  codec: CacheCodec = JSON_CODEC,
): CachedEntry<T> | null {
  return useSyncExternalStore(
    subscribe,
    () => readCache<T>(key, maxAgeMs, codec),
    () => null,
  );
}
