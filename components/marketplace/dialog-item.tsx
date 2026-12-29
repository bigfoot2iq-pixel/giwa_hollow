"use client";

/** What the trading dialogs work on. Kept apart from them so pages can build an item without loading the dialogs. */

import { useCollectionManifest, useTokenMeta } from "@/lib/marketplace/hooks/tokens";
import type { MarketCollection, MarketListing } from "@/lib/marketplace/types";
import { NftImage } from "./ui";

export interface DialogItem {
  collection: MarketCollection;
  tokenId: bigint;
  name: string;
  /** Small image (thumbnail when available). */
  image?: string;
  /** Full-size image, used when the thumbnail is missing. */
  fullImage?: string;
}

/** Build a dialog item from whatever metadata is at hand. */
export function toDialogItem(
  collection: MarketCollection,
  tokenId: bigint,
  meta?: { name?: string; thumbnail?: string; image?: string } | null,
): DialogItem {
  return {
    collection,
    tokenId,
    name: meta?.name ?? `${collection.meta.name} #${tokenId}`,
    image: meta?.thumbnail ?? meta?.image,
    fullImage: meta?.image,
  };
}

export interface CheckoutLine {
  listing: MarketListing;
  item: DialogItem;
}

/**
 * Images (and a better name) for an item built without metadata, e.g. from a
 * collection with no manifest: resolves tokenURI on demand.
 */
export function useItemDisplay(item: DialogItem) {
  const needs = !item.image && !item.fullImage;
  const manifest = useCollectionManifest(needs ? item.collection : undefined);
  const { meta } = useTokenMeta(needs ? item.collection : null, needs ? item.tokenId : undefined, manifest.data, manifest.isError);
  return {
    name: needs && meta?.name ? meta.name : item.name,
    sources: needs ? [meta?.thumbnail, meta?.image] : [item.image, item.fullImage],
  };
}

export function ItemImage({ item, className }: { item: DialogItem; className?: string }) {
  const display = useItemDisplay(item);
  return <NftImage sources={display.sources} alt={display.name} className={className} />;
}

/** Square tile used by "choose an item" pickers. */
export function PickTile({ item, onPick }: { item: DialogItem; onPick: (item: DialogItem) => void }) {
  const display = useItemDisplay(item);
  return (
    <button
      type="button"
      onClick={() => onPick({ ...item, name: display.name, image: display.sources[0], fullImage: display.sources[1] })}
      className="overflow-hidden rounded-2xl border border-ink/10 bg-paper text-left transition hover:border-iris/40"
    >
      <NftImage sources={display.sources} alt={display.name} className="aspect-square" />
      <p className="truncate px-2 py-1.5 text-[11px] font-semibold text-ink">{display.name}</p>
    </button>
  );
}
