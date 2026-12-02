/**
 * Static trait manifests (scripts/build-marketplace-assets.mjs).
 *
 * A manifest lists every token's traits as small integers, so the collection
 * page can filter by trait, show trait counts and rank rarity entirely in the
 * browser from one cached static file — no API route, no per-token request.
 *
 * Pure (no `@/` imports) so the node test runner can load it directly.
 */
import { fillTemplate, resolveMediaUrl } from "./metadata.ts";
import type { TokenTrait } from "./types.ts";

export interface RawManifest {
  version: number;
  slug: string;
  startId: number;
  count: number;
  traits: { type: string; values: string[] }[];
  /** tokens[i][t] = value index of trait t for token startId+i, or -1. */
  tokens: number[][];
  imageTemplate?: string;
  images?: (string | null)[];
  nameTemplate?: string;
  names?: (string | null)[];
}

export interface CollectionManifest extends RawManifest {
  /** valueCounts[t][v] = tokens with value v of trait t. */
  valueCounts: number[][];
  /** rank[i] = rarity rank of token startId+i (1 = rarest). */
  ranks: number[];
}

export function isRawManifest(value: unknown): value is RawManifest {
  if (!value || typeof value !== "object") return false;
  const m = value as RawManifest;
  return (
    Number.isSafeInteger(m.startId) &&
    Number.isSafeInteger(m.count) &&
    m.count >= 0 &&
    Array.isArray(m.traits) &&
    Array.isArray(m.tokens) &&
    m.tokens.length === m.count &&
    m.traits.every((t) => typeof t?.type === "string" && Array.isArray(t.values))
  );
}

/**
 * Add trait counts and a rarity rank. The score is the sum of 1/frequency
 * over a token's traits (the "rarity score" method marketplaces use); ties
 * keep token order so ranks are stable.
 */
export function prepareManifest(raw: RawManifest): CollectionManifest {
  const valueCounts = raw.traits.map((trait) => new Array<number>(trait.values.length).fill(0));
  for (const row of raw.tokens) {
    row.forEach((valueIndex, traitIndex) => {
      if (valueIndex >= 0 && valueCounts[traitIndex]?.[valueIndex] !== undefined) {
        valueCounts[traitIndex][valueIndex] += 1;
      }
    });
  }

  const total = Math.max(1, raw.count);
  const scores = raw.tokens.map((row) =>
    row.reduce((score, valueIndex, traitIndex) => {
      const count = valueIndex >= 0 ? valueCounts[traitIndex]?.[valueIndex] : undefined;
      return count ? score + total / count : score;
    }, 0),
  );

  const order = scores.map((score, index) => ({ score, index }));
  order.sort((a, b) => b.score - a.score || a.index - b.index);
  const ranks = new Array<number>(raw.count);
  order.forEach((entry, position) => {
    ranks[entry.index] = position + 1;
  });

  return { ...raw, valueCounts, ranks };
}

export function manifestIndex(manifest: RawManifest, tokenId: bigint | number): number | null {
  const index = Number(tokenId) - manifest.startId;
  return Number.isSafeInteger(index) && index >= 0 && index < manifest.count ? index : null;
}

export function manifestTokenIds(manifest: RawManifest): bigint[] {
  return Array.from({ length: manifest.count }, (_, i) => BigInt(manifest.startId + i));
}

export function manifestTraits(manifest: CollectionManifest, tokenId: bigint | number): TokenTrait[] {
  const index = manifestIndex(manifest, tokenId);
  if (index === null) return [];
  const row = manifest.tokens[index];
  const traits: TokenTrait[] = [];
  manifest.traits.forEach((trait, traitIndex) => {
    const valueIndex = row[traitIndex];
    if (valueIndex === undefined || valueIndex < 0) return;
    const count = manifest.valueCounts[traitIndex][valueIndex];
    traits.push({
      type: trait.type,
      value: trait.values[valueIndex],
      count,
      share: manifest.count ? count / manifest.count : undefined,
    });
  });
  return traits;
}

export function manifestRank(manifest: CollectionManifest, tokenId: bigint | number): number | undefined {
  const index = manifestIndex(manifest, tokenId);
  return index === null ? undefined : manifest.ranks[index];
}

export function manifestName(manifest: RawManifest, tokenId: bigint | number): string | undefined {
  const index = manifestIndex(manifest, tokenId);
  if (index === null) return undefined;
  if (manifest.nameTemplate) return fillTemplate(manifest.nameTemplate, tokenId);
  return manifest.names?.[index] ?? undefined;
}

export function manifestImage(manifest: RawManifest, tokenId: bigint | number): string | undefined {
  const index = manifestIndex(manifest, tokenId);
  if (index === null) return undefined;
  const raw = manifest.imageTemplate
    ? fillTemplate(manifest.imageTemplate, tokenId)
    : manifest.images?.[index] ?? undefined;
  return resolveMediaUrl(raw);
}

/** Trait filter: { [traitIndex]: Set<valueIndex> }. Within a trait values OR; across traits AND. */
export type TraitSelection = Record<number, Set<number>>;

export function matchesTraits(
  manifest: RawManifest,
  tokenId: bigint | number,
  selection: TraitSelection,
): boolean {
  const entries = Object.entries(selection).filter(([, values]) => values.size > 0);
  if (entries.length === 0) return true;
  const index = manifestIndex(manifest, tokenId);
  if (index === null) return false;
  const row = manifest.tokens[index];
  return entries.every(([traitIndex, values]) => values.has(row[Number(traitIndex)]));
}
