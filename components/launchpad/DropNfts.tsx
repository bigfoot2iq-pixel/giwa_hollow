"use client";

import { memo, useState, type ReactNode } from "react";
import { ArrowUpRight, Share2 } from "lucide-react";
import Link from "@/components/ui/link";
import { Modal, NftImage } from "@/components/marketplace/ui";
import { EXPLORER_URL } from "@/lib/marketplace/config";
import { txUrl } from "@/lib/marketplace/hooks/flow";
import { useTokenMeta } from "@/lib/marketplace/hooks/tokens";
import { dropPictures, type LaunchpadDrop } from "@/lib/launchpad/drops";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";
import type { MarketCollection } from "@/lib/marketplace/types";
import { cn } from "@/lib/utils/cn";

export function useDropNft(collection: MarketCollection, tokenId: bigint) {
  const { meta, isLoading } = useTokenMeta(collection, tokenId);
  return {
    meta,
    name: meta?.name ?? `${collection.meta.name} #${tokenId}`,
    // The cover would pass for the wrong NFT, so a missing picture stays empty.
    image: { sources: [meta?.image], loading: isLoading },
  };
}

function NftCard({ collection, tokenId, onOpen }: { collection: MarketCollection; tokenId: bigint; onOpen: () => void }) {
  const { name, image } = useDropNft(collection, tokenId);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group overflow-hidden rounded-[22px] border border-ink/10 bg-paper text-left transition duration-300 hover:-translate-y-1 hover:border-iris/30"
    >
      <NftImage resized {...image} alt={name} className="aspect-square" imgClassName="group-hover:scale-[1.04] transition duration-500" />
      <div className="px-3.5 py-3">
        <p className="truncate text-[12.5px] font-semibold text-ink">{name}</p>
        <p className="mt-0.5 truncate font-mono text-[9.5px] text-ink-mute">{collection.meta.name} · #{String(tokenId)}</p>
      </div>
    </button>
  );
}

/** Tiles under the large picture. */
const ARTWORK_TILES = 4;

/** The collection's pictures, then its newest pieces; picking one shows it large. */
export const DropArtwork = memo(function DropArtwork({ drop, collection, latest }: { drop: LaunchpadDrop; collection: MarketCollection; latest: bigint[] }) {
  const pictures = dropPictures(drop);
  /** A number is one of the pictures, a bigint a minted NFT. */
  const [picked, setPicked] = useState<number | bigint>(0);
  const nfts = latest.slice(0, ARTWORK_TILES - pictures.length);
  return (
    <div className="lg:sticky lg:top-[100px]">
      {typeof picked === "number" ? (
        <NftImage
          key={picked}
          resized
          sources={[resolveMediaUrl(pictures[picked] ?? pictures[0])]}
          alt={`${drop.name} artwork`}
          eager
          className="aspect-square w-full rounded-[26px] border border-ink/[0.08]"
        />
      ) : (
        <LargeNft key={String(picked)} collection={collection} tokenId={picked} />
      )}
      {pictures.length + nfts.length > 1 && (
        <div className="mt-3 grid grid-cols-4 gap-3" role="group" aria-label="Artwork">
          {pictures.map((url, index) => (
            <button
              key={index}
              type="button"
              aria-label={`Artwork ${index + 1}`}
              aria-pressed={picked === index}
              onClick={() => setPicked(index)}
              className={cn("overflow-hidden rounded-xl border-2 transition", picked === index ? "border-iris" : "border-transparent opacity-70 hover:opacity-100")}
            >
              <NftImage resized sources={[resolveMediaUrl(url)]} alt="" className="aspect-square w-full" />
            </button>
          ))}
          {nfts.map((id) => (
            <Thumb key={String(id)} collection={collection} tokenId={id} active={picked === id} onSelect={() => setPicked(id)} size="aspect-square w-full" />
          ))}
        </div>
      )}
    </div>
  );
});

function LargeNft({ collection, tokenId }: { collection: MarketCollection; tokenId: bigint }) {
  const { name, image } = useDropNft(collection, tokenId);
  return <NftImage resized {...image} alt={name} eager className="aspect-square w-full rounded-[26px] border border-ink/[0.08]" />;
}

/** A grid of a collection's NFTs; each opens in a viewer. */
export const DropNftGrid = memo(function DropNftGrid({ collection, tokenIds }: { collection: MarketCollection; tokenIds: bigint[] }) {
  const [open, setOpen] = useState<bigint | null>(null);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tokenIds.map((id) => <NftCard key={String(id)} collection={collection} tokenId={id} onOpen={() => setOpen(id)} />)}
      </div>
      {open !== null && <NftViewer collection={collection} tokenId={open} onClose={() => setOpen(null)} />}
    </>
  );
});

export function NftViewer({ collection, tokenId, onClose }: { collection: MarketCollection; tokenId: bigint; onClose: () => void }) {
  const { meta, name, image } = useDropNft(collection, tokenId);
  return (
    <Modal open onClose={onClose} eyebrow={collection.meta.name} title={name}>
      <NftImage resized {...image} alt={name} eager className="aspect-square rounded-[22px]" />
      {meta?.description && <p className="mt-4 whitespace-pre-line text-[12px] leading-6 text-ink-soft">{meta.description}</p>}
      <Traits traits={meta?.traits} />
      <a
        href={`${EXPLORER_URL}/token/${collection.address}/instance/${tokenId}`}
        target="_blank"
        rel="noopener noreferrer"
        className="btn-soft mt-5 h-11 w-full text-[11px]"
      >
        View on GIWA Explorer <ArrowUpRight className="size-3.5" />
      </a>
    </Modal>
  );
}

function Traits({ traits }: { traits?: { type: string; value: string }[] }) {
  if (!traits?.length) return null;
  return (
    <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
      {traits.map((trait, index) => (
        <div key={index} className="rounded-xl border border-iris/15 bg-iris/[0.05] px-3 py-2">
          <dt className="truncate font-mono text-[9px] text-ink-mute">{trait.type}</dt>
          <dd className="mt-0.5 truncate text-[12px] font-semibold text-ink">{trait.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Shown when a mint confirms: the NFTs the wallet actually received. */
export function MintReveal({
  collection, tokenIds, hash, onClose,
}: {
  collection: MarketCollection;
  /** Read from the mint receipt, never empty. */
  tokenIds: bigint[];
  hash: string;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(tokenIds[0]);
  const { meta, name, image } = useDropNft(collection, selected);
  const many = tokenIds.length > 1;

  const share = () => {
    const what = many ? `${tokenIds.length} ${collection.meta.name} NFTs` : name;
    const text = `I just minted ${what} on the ARIWA launchpad.\n\n${window.location.origin}/launchpad/${collection.slug}`;
    window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  };

  return (
    <Modal
      open
      onClose={onClose}
      eyebrow="Mint confirmed"
      title={many ? `${tokenIds.length} NFTs are yours` : `${name} is yours`}
      footer={
        <div className="grid grid-cols-2 gap-2">
          <Link href="/profile" className="btn-iris h-11 text-[11px]">View in my profile</Link>
          <button type="button" onClick={share} className="btn-soft h-11 text-[11px]">
            <Share2 className="size-3.5" /> Share on X
          </button>
        </div>
      }
    >
      <div key={String(selected)} className="animate-rise">
        <NftImage resized {...image} alt={name} eager className="aspect-square rounded-[22px]" />
      </div>
      {many && (
        <>
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="NFTs you minted">
            {tokenIds.map((id) => (
              <Thumb key={String(id)} collection={collection} tokenId={id} active={id === selected} onSelect={() => setSelected(id)} />
            ))}
          </div>
          <p className="mt-2 text-[13px] font-semibold text-ink">{name}</p>
        </>
      )}
      <Traits traits={meta?.traits} />
      <p className="mt-4 text-center">
        <a href={txUrl(hash)} target="_blank" rel="noopener noreferrer" className="text-[11.5px] font-semibold text-iris-deep hover:underline">
          View transaction
        </a>
      </p>
    </Modal>
  );
}

function Thumb({
  collection, tokenId, active, onSelect, size = "size-16",
}: {
  collection: MarketCollection;
  tokenId: bigint;
  active: boolean;
  onSelect: () => void;
  size?: string;
}) {
  const { name, image } = useDropNft(collection, tokenId);
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={active}
      onClick={onSelect}
      className={cn("shrink-0 overflow-hidden rounded-xl border-2 transition", active ? "border-iris" : "border-transparent opacity-70 hover:opacity-100")}
    >
      <NftImage resized {...image} alt="" className={size} />
    </button>
  );
}

export function NftSection({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="mt-12">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-header text-[22px] font-extrabold tracking-[-0.03em] text-ink">{title}</h2>
        {note && <p className="font-mono text-[10.5px] text-ink-mute">{note}</p>}
      </div>
      {children}
    </section>
  );
}
