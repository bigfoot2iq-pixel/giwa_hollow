"use client";

import { useId, useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { FieldLabel, NftImage } from "@/components/marketplace/ui";
import { findToken, shrinkPicture } from "@/lib/launchpad/art";
import { GALLERY_KEYS, MAX_ARTWORK_BYTES, normalizeArt } from "@/lib/launchpad/drops";
import { resolveMediaUrl } from "@/lib/marketplace/metadata";

type GalleryKey = (typeof GALLERY_KEYS)[number];

export interface ArtworkSources {
  /** Stores a picture and returns its public URL. */
  upload: (picture: Blob) => Promise<string>;
  /** The collection's IPFS metadata folder, or null when it has none yet. */
  findFolder: () => Promise<string | null>;
}

/** The pictures next to the mint panel: from the admin's computer, or one of the collection's NFTs. */
export function ArtworkPicker({
  value, onChange, ...sources
}: ArtworkSources & {
  value: Record<GalleryKey, string>;
  onChange: (key: GalleryKey, url: string) => void;
}) {
  return (
    <fieldset className="rounded-2xl border border-ink/[0.1] bg-paper/60 p-4 md:col-span-2">
      <legend className="sr-only">Artwork</legend>
      <p className="text-[13px] font-semibold text-ink">Artwork</p>
      <p className="mt-1 text-[11.5px] leading-5 text-ink-mute">
        Up to {GALLERY_KEYS.length} pictures shown large next to the mint panel. Upload them, or enter the number of an NFT to use its picture.
        Square pictures fit best. Without any, the cover art is shown. Save the details to publish them.
      </p>
      <div className="mt-4 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {GALLERY_KEYS.map((key, index) => (
          <Slot key={key} label={`Artwork ${index + 1}`} url={value[key]} onChange={(url) => onChange(key, url)} {...sources} />
        ))}
      </div>
    </fieldset>
  );
}

function Slot({
  label, url, onChange, upload, findFolder,
}: ArtworkSources & { label: string; url: string; onChange: (url: string) => void }) {
  const fileId = useId();
  const nftId = useId();
  const [nft, setNft] = useState("");
  const [busy, setBusy] = useState<"upload" | "nft" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = resolveMediaUrl(url);

  async function run(kind: "upload" | "nft", find: () => Promise<string>) {
    setBusy(kind);
    setError(null);
    try {
      onChange(await find());
    } catch (findError) {
      setError((findError as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const uploadFile = (file: File) =>
    run("upload", async () => {
      const picture = await shrinkPicture(file);
      if (picture.size > MAX_ARTWORK_BYTES) throw new Error("The picture is too large. Keep it under 8 MB.");
      const uploaded = await upload(picture);
      setNft("");
      return uploaded;
    });

  const pickNft = () =>
    run("nft", async () => {
      const id = nft.trim();
      if (!/^[1-9]\d{0,8}$/.test(id)) throw new Error("Enter an NFT number, like 12.");
      const folder = await findFolder();
      if (!folder) throw new Error("This collection has no IPFS metadata folder yet. Add it first, or upload a picture.");
      const found = await findToken(folder, id);
      if (!found) throw new Error(`NFT #${id} was not found in the collection's IPFS folder.`);
      const image = found.token.image && normalizeArt(found.token.image);
      if (!image) throw new Error(`NFT #${id} has no picture that can be used.`);
      return image;
    });

  return (
    <div>
      <label
        htmlFor={fileId}
        className="group relative block cursor-pointer overflow-hidden rounded-2xl border border-ink/10 focus-within:ring-2 focus-within:ring-iris"
      >
        <input
          id={fileId}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          disabled={busy !== null}
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            // So that picking the same file again still counts as a change.
            event.target.value = "";
            if (file) void uploadFile(file);
          }}
        />
        {source ? (
          <NftImage key={source} resized sources={[source]} alt={`${label} preview`} className="aspect-square w-full" />
        ) : (
          <span className="block aspect-square w-full bg-cream-3" />
        )}
        <span className="absolute inset-x-2 bottom-2 flex items-center justify-center gap-1.5 rounded-xl bg-paper/90 px-3 py-2 text-[11px] font-semibold text-ink transition group-hover:bg-paper">
          {busy === "upload" ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
          {busy === "upload" ? "Uploading…" : source ? `Replace ${label.toLowerCase()}` : `Upload ${label.toLowerCase()}`}
        </span>
      </label>

      <div className="mt-3">
        <FieldLabel htmlFor={nftId}>Or use an NFT</FieldLabel>
        <div className="flex gap-2">
          <input
            id={nftId}
            className="field min-w-0 flex-1"
            inputMode="numeric"
            placeholder="NFT number"
            value={nft}
            disabled={busy !== null}
            onChange={(event) => setNft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void pickNft();
            }}
          />
          <button type="button" disabled={busy !== null || !nft.trim()} onClick={() => void pickNft()} className="btn-soft h-12 px-4 text-[11px]">
            {busy === "nft" && <Loader2 className="size-3.5 animate-spin" />}
            Use
          </button>
        </div>
      </div>

      {error && <p role="alert" className="mt-2 text-[11.5px] leading-5 text-danger-ink">{error}</p>}
      {url && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => {
            setNft("");
            setError(null);
            onChange("");
          }}
          className="mt-2 text-[11px] font-semibold text-danger-ink hover:underline"
        >
          Remove
        </button>
      )}
    </div>
  );
}
